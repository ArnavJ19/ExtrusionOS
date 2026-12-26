-- The AI answers customers of a dealer by itself, as far as the dealer allows. The model only turns words into lines; the database prices,
-- checks, decides and writes every text a customer gets. Three modes: simulation sends nothing, supervised asks a person for each message,
-- autonomous sends what its switch allows. What is unclear goes to a person. Every step is on record.
begin;
set local lock_timeout = '5s';

create table public.trade_ai_sales (
  unit_id uuid primary key, id uuid generated always as (unit_id) stored, company_id uuid not null, is_on boolean not null default false, mode text not null default 'simulation' check (mode in ('simulation', 'supervised', 'autonomous')),
  reply_on boolean not null default false, paper_on boolean not null default false, order_on boolean not null default false, stopped boolean not null default false, stopped_by uuid, stopped_at timestamptz,
  wait_seconds integer not null default 90 check (wait_seconds between 0 and 3600), follow_on boolean not null default false, follow_max integer not null default 2 check (follow_max between 1 and 5), follow_hours integer[] not null default '{24,72}' check (cardinality(follow_hours) between 1 and 5 and 1 <= all(follow_hours) and 720 >= all(follow_hours)),
  quiet_from integer not null default 21 check (quiet_from between 0 and 23), quiet_to integer not null default 9 check (quiet_to between 0 and 23), changed_by uuid, changed_at timestamptz, foreign key (company_id, unit_id) references public.trade_units(company_id, id));
create table public.trade_ai_steps (
  id uuid primary key default gen_random_uuid(), company_id uuid not null, unit_id uuid not null, conversation_id uuid not null references public.trade_conversations(id), enquiry_id uuid references public.trade_docs(id), doc_id uuid references public.trade_docs(id), outbox_id uuid references public.trade_outbox(id),
  step text not null check (step in ('read', 'lines', 'asked', 'paper', 'price_approval', 'accepted', 'order', 'order_failed', 'closed', 'follow_up', 'person', 'staff_needed', 'approved', 'discarded', 'failed')), actor text not null check (actor in ('ai', 'customer', 'person', 'system')), actor_id uuid, note text check (length(note) <= 600), created_at timestamptz not null default clock_timestamp(), foreign key (company_id, unit_id) references public.trade_units(company_id, id));
create index trade_ai_steps_unit on public.trade_ai_steps(unit_id, created_at desc);
create index trade_ai_steps_talk on public.trade_ai_steps(conversation_id, created_at desc);
alter table public.trade_ai_runs alter column requested_by drop not null;   -- empty: the AI read it by itself
alter table public.trade_approvals add column by_ai boolean not null default false;

create function private.trade_sales_rules(p_company uuid, p_unit uuid) returns void language sql security definer set search_path = public, private as $$
  insert into public.trade_alert_rules(company_id, unit_id, event_key, label, roles, priority, escalate_roles) values
    (p_company, p_unit, 'sales_person', 'A customer needs a person', array['sales_executive', 'sales_manager'], 'high', array['sales_manager']),
    (p_company, p_unit, 'sales_approve', 'A message of the AI waits for approval', array['sales_manager'], 'normal', array['sales_manager']) on conflict do nothing;
  insert into public.trade_ai_sales(company_id, unit_id) values (p_company, p_unit) on conflict do nothing $$;
create function private.trade_seed_sales() returns trigger language plpgsql security definer set search_path = public, private as $$ begin perform private.trade_sales_rules(new.company_id, new.id); return new; end $$;
create trigger zzz_trade_seed_sales after insert on public.trade_units for each row execute function private.trade_seed_sales();
select private.trade_sales_rules(company_id, id) from public.trade_units;

/* Papers and price questions the AI makes carry its mark. A mark a person's own request could not set: only the functions below switch it on, for their transaction. */
create function private.trade_mark_ai() returns trigger language plpgsql security definer set search_path = public, private as $$
begin
  if current_setting('trade.ai_sales', true) = 'on' then if tg_table_name = 'trade_approvals' then new.by_ai := true; else new.data := new.data || '{"ai_sales": true}'::jsonb; end if; end if; return new;
end $$;
create trigger b_trade_mark_ai before insert on public.trade_docs for each row execute function private.trade_mark_ai();
create trigger b_trade_mark_ai before insert on public.trade_approvals for each row execute function private.trade_mark_ai();

-- ------------------------------------------------------------------ small rules in one place
create function private.trade_ai_allowed(p_unit uuid) returns boolean language sql stable security definer set search_path = public, private as $$
  select exists (select 1 from public.trade_units u join public.company_settings z on z.company_id = u.company_id where u.id = p_unit and u.is_active and z.ai_enabled and z.allow_external_ai and coalesce((u.settings ->> 'ai_enabled')::boolean, false)) $$;
/* The rules while the AI may work; empty when it is off, stopped or not allowed. The lock makes an emergency stop wait for nobody and nobody overtake it. */
create function private.trade_sales_on(p_unit uuid) returns public.trade_ai_sales language plpgsql security definer set search_path = public, private as $$
declare r public.trade_ai_sales; begin select * into r from public.trade_ai_sales where unit_id = p_unit and is_on and not stopped for share; if not found or not private.trade_ai_allowed(p_unit) then return null; end if; return r; end $$;
create function private.trade_sales_ctx(p_unit uuid) returns private.trade_ctx language plpgsql stable security definer set search_path = public, private as $$ declare c private.trade_ctx := private.trade_system_ctx(p_unit); begin c.actor_name := 'AI sales'; return c; end $$;
create function private.trade_sales_step(v public.trade_conversations, p_step text, p_actor text, p_note text default null, p_doc uuid default null, p_outbox uuid default null, p_by uuid default null) returns void language sql security definer set search_path = public, private as $$
  insert into public.trade_ai_steps(company_id, unit_id, conversation_id, enquiry_id, doc_id, outbox_id, step, actor, actor_id, note) values (v.company_id, v.unit_id, v.id, v.enquiry_id, p_doc, p_outbox, p_step, p_actor, p_by, left(p_note, 600)) $$;
/* No message at night: moved to the end of the quiet hours, India time. */
create function private.trade_quiet(p_at timestamptz, p_from integer, p_to integer) returns timestamptz language sql immutable set search_path = pg_catalog as $$
  select case when p_from = p_to or not case when p_from > p_to then h >= p_from or h < p_to else h >= p_from and h < p_to end then p_at
    else (date_trunc('day', l) + make_interval(hours => p_to) + case when h >= p_to then interval '1 day' else interval '0' end) at time zone 'Asia/Kolkata' end from (select p_at at time zone 'Asia/Kolkata' l, extract(hour from p_at at time zone 'Asia/Kolkata')::integer h) x $$;
/* Is this a yes to the paper? "yes": only words of agreement, with a clear one. "weak": "ok", "haan" and the like. Empty: anything else, also a yes with a condition. */
create function private.trade_sales_yes(p_text text, p_no text) returns text language plpgsql immutable set search_path = public, private as $$
declare v text := lower(regexp_replace(coalesce(p_text, ''), '^Subject: [^\n]*\n+', '')); v_no text := lower(p_no); w text; v_has boolean; v_strong boolean := false; v_weak boolean := false; v_ask boolean := false;
begin
  v_has := strpos(v, v_no) > 0; v := replace(v, v_no, ' '); v := regexp_replace(v, '[👍🙏✅👌]', ' ok ', 'g'); if v ~ '[0-9?]' then return null; end if;
  for w in select y from regexp_split_to_table(v, '[\s!-/:-@\[-`{-~।…‘’“”]+') y where y <> '' loop
    if w in ('confirm', 'confirmed', 'accept', 'accepted', 'agree', 'agreed', 'approve', 'approved', 'कन्फर्म', 'कंफर्म', 'स्वीकार', 'पक्का', 'मंज़ूर', 'मंजूर') then v_strong := true;
    elsif w in ('ok', 'okay', 'okey', 'k', 'hmm', 'yes', 'ya', 'haan', 'han', 'ha', 'ji', 'theek', 'thik', 'tik', 'hai', 'he', 'fine', 'done', 'हाँ', 'हां', 'जी', 'ठीक', 'है', 'ओके') then v_weak := true;
    elsif w in ('please', 'pls', 'plz', 'kindly', 'कृपया') then v_ask := true;
    elsif w not in ('we', 'i', 'the', 'this', 'order', 'proforma', 'pi', 'invoice', 'sir', 'madam', 'bhai', 'kar', 'karo', 'do', 'dijiye', 'dijiyega', 'karen', 'kijiye', 'thanks', 'thank', 'you', 'dhanyavad', 'shukriya', 'कर', 'करो', 'करें', 'दो', 'दीजिए', 'ऑर्डर', 'प्रोफॉर्मा', 'धन्यवाद') then return null; end if;
  end loop;
  return case when (v_strong and (v_has or not v_ask)) or (v_weak and v_has and not v_ask) then 'yes' when v_strong or v_weak or v_has then 'weak' end;
end $$;

-- ------------------------------------------------------------------ the texts a customer gets: fixed wording, never the model's
create function private.trade_sales_question(p_reason text, p_section text, p_hi boolean) returns text language sql immutable set search_path = pg_catalog as $$
  select string_agg(z.q, ' ' order by z.n) from (select distinct on (q) n, q from (select n, case
      when r like 'The section number is missing%' or r like 'The customer did not write%' then case when p_hi then 'कौन सा सेक्शन नंबर चाहिए?' else 'Which section number do you need?' end
      when r like '%is not in the catalogue%' then case when p_hi then 'सेक्शन ' || p_section || ' हमारे पास नहीं है। कृपया नंबर देख लें।' else 'We have no section ' || p_section || '. Please check the number.' end
      when r like '%more than one variant%' then case when p_hi then 'कौन सी फ़िनिश या रंग चाहिए?' else 'Which finish or colour do you need?' end
      when r like 'The quantity is missing%' then case when p_hi then 'कितनी मात्रा चाहिए?' else 'How many do you need?' end
      when r like 'The unit is missing%' then case when p_hi then 'मात्रा पीस, किलो या बंडल में है?' else 'Is the quantity in pieces, kg or bundles?' end
      when r like 'Is the length in%' then case when p_hi then 'लंबाई फुट, मीटर या मिमी में है?' else 'Is the length in feet, metres or mm?' end
      when r like 'The length looks wrong%' then case when p_hi then 'कृपया लंबाई देख लें।' else 'Please check the length.' end
      when r like 'The length is missing%' then case when p_hi then 'कितनी लंबाई चाहिए?' else 'What length do you need?' end end q
    from regexp_split_to_table(coalesce(p_reason, ''), '; ') with ordinality y(r, n)) x where q is not null order by q, n) z $$;
create function private.trade_sales_text(v public.trade_conversations, p_kind text, d public.trade_docs, q public.trade_docs, p_order text default null) returns text language plpgsql stable security definer set search_path = public, private as $$
declare hi boolean := coalesce(d.data ->> 'language', 'EN') in ('HI', 'HINGLISH'); v_dealer text := private.trade_dealer_name(v.unit_id); v_all text; v_list text; v_until text := to_char(q.valid_until, 'DD-MM-YYYY'); v_bye text;
begin
  v_bye := case when hi then E'\n\nधन्यवाद,\n' else E'\n\nRegards,\n' end || v_dealer;
  if p_kind = 'ask' then
    v_all := private.trade_said(d.id);
    -- A line is named by what the customer wrote; words that are only the model's never reach the customer.
    select string_agg(l.line_no || '. ' || coalesce(nullif(concat_ws(' ', case when strpos(lower(v_all), lower(l.description)) > 0 then left(l.description, 80) end, case when private.trade_section_in_text(l.data ->> 'section', v_all) and strpos(lower(l.description), lower(l.data ->> 'section')) = 0 then left(l.data ->> 'section', 40) end), ''), case when hi then 'आइटम' else 'Item' end) || ': ' || coalesce(private.trade_sales_question(l.data ->> 'reason', left(coalesce(l.data ->> 'section', ''), 40), hi), case when hi then 'कृपया पूरा लिखें।' else 'Please write it in full.' end), E'\n' order by l.line_no) into v_list from public.trade_doc_lines l where l.doc_id = d.id and l.status = 'unresolved';
    return case when hi then E'नमस्ते,\nआपका प्रोफॉर्मा बनाने के लिए कृपया यह जानकारी दें:\n' else E'Namaste,\nTo prepare your proforma we need a little more detail:\n' end || left(v_list, 3000) || v_bye;
  elsif p_kind = 'file' then return case when hi then E'नमस्ते,\nआपकी फ़ाइल मिल गई है, पर हम उसे यहाँ पढ़ नहीं सकते। कृपया सेक्शन नंबर, मात्रा और लंबाई लिखकर भेजें।' else E'Namaste,\nWe have your file, but cannot read it here. Please write the section numbers, quantities and lengths as text.' end || v_bye;
  elsif p_kind = 'paper' then return case when hi then E'नमस्ते,\nप्रोफॉर्मा ' || q.doc_no || ' (₹' || to_char(q.grand_total, 'FM99,99,99,99,990.00') || ') साथ में है। यह ' || v_until || E' तक मान्य है।\nपक्का करने के लिए यह लिखकर भेजें: CONFIRM ' || q.doc_no else E'Namaste,\nPlease find proforma ' || q.doc_no || ' for ₹' || to_char(q.grand_total, 'FM99,99,99,99,990.00') || ' attached. It is valid until ' || v_until || E'.\nTo confirm it, please reply: CONFIRM ' || q.doc_no end || v_bye;
  elsif p_kind = 'confirm' then return case when hi then E'धन्यवाद। कोई गलती न हो, इसलिए कृपया ठीक यही लिखकर भेजें: CONFIRM ' else E'Thank you. So that there is no mistake, please reply with exactly this: CONFIRM ' end || q.doc_no || v_bye;
  elsif p_kind = 'thanks' then return case when hi then 'धन्यवाद। प्रोफॉर्मा ' || q.doc_no || ' पर आपकी हाँ हमें मिल गई है।' || coalesce(' आपका ऑर्डर नंबर ' || p_order || ' है।', '') else 'Thank you. We have your confirmation of proforma ' || q.doc_no || '.' || coalesce(' Your order number is ' || p_order || '.', '') end || v_bye;
  elsif q.id is not null then return case when hi then E'नमस्ते,\nप्रोफॉर्मा ' || q.doc_no || ' की याद दिला रहे हैं। यह ' || v_until || E' तक मान्य है।\nपक्का करने के लिए यह लिखकर भेजें: CONFIRM ' || q.doc_no || E'\nऔर संदेश नहीं चाहिए तो STOP लिखें।' else E'Namaste,\nA gentle reminder of proforma ' || q.doc_no || ', valid until ' || v_until || E'.\nTo confirm it, please reply: CONFIRM ' || q.doc_no || E'\nReply STOP if you want no more messages.' end || v_bye;
  else return case when hi then E'नमस्ते,\nआपकी पूछताछ के लिए हमें अब भी कुछ जानकारी चाहिए। कृपया हमारे पिछले सवाल का जवाब दें।\nऔर संदेश नहीं चाहिए तो STOP लिखें।' else E'Namaste,\nWe still need a few details for your enquiry. Please answer our last question.\nReply STOP if you want no more messages.' end || v_bye; end if;
end $$;

-- ------------------------------------------------------------------ steps
/* What becomes of a message the AI wrote. */
create function private.trade_sales_gate(r public.trade_ai_sales, p_what text) returns text language sql immutable set search_path = pg_catalog as $$
  select case when r.mode = 'simulation' then 'simulated' when r.mode = 'autonomous' and case p_what when 'paper' then r.paper_on else r.reply_on end then 'queued' else 'held' end $$;
create function private.trade_sales_send(r public.trade_ai_sales, v public.trade_conversations, p_kind text, p_doc uuid, p_body text, p_key text) returns uuid language plpgsql security definer set search_path = public, private as $$
declare v_state text := private.trade_sales_gate(r, case p_kind when 'quote' then 'paper' else 'reply' end); v_id uuid;
begin
  v_id := private.trade_talk_send(v, p_kind, p_doc, left(p_body, 4000), null, 'ai:' || p_key, true, v_state);
  if v_id is not null and v_state = 'held' then perform private.trade_alert(private.trade_system_ctx(v.unit_id), 'sales_approve', v.site_id, coalesce(p_doc, v.enquiry_id), 'Approve the message to ' || coalesce(v.contact_name, v.contact), left(p_body, 300), 'approve:' || v.id); end if;
  return v_id;
end $$;
create function private.trade_sales_person(v public.trade_conversations, p_reason text) returns void language plpgsql security definer set search_path = public, private as $$
begin
  update public.trade_conversations set handler = 'person', taken_by = null, taken_at = null, reason = left(p_reason, 500), waiting = true, updated_at = clock_timestamp() where id = v.id;
  update public.trade_outbox set status = 'cancelled', error = 'It went to a person', updated_at = clock_timestamp() where conversation_id = v.id and by_ai and status in ('queued', 'held'); perform private.trade_alert_clear(v.unit_id, 'approve:' || v.id);
  update public.trade_jobs set status = 'cancelled', finished_at = clock_timestamp(), result = 'It went to a person' where conversation_id = v.id and kind <> 'file' and status = 'queued';
  perform private.trade_sales_step(v, 'person', 'system', p_reason); perform private.trade_alert(private.trade_system_ctx(v.unit_id), 'sales_person', v.site_id, v.enquiry_id, coalesce(v.contact_name, v.contact) || ' needs a person', p_reason, 'person:' || v.id);
end $$;
/* Someone of the staff has to do one thing; then the AI goes on by itself. */
create function private.trade_sales_wait(v public.trade_conversations, p_reason text) returns void language plpgsql security definer set search_path = public, private as $$
begin perform private.trade_sales_step(v, 'staff_needed', 'system', p_reason); perform private.trade_alert(private.trade_system_ctx(v.unit_id), 'sales_person', v.site_id, v.enquiry_id, coalesce(v.contact_name, v.contact) || ' waits for you', p_reason, 'person:' || v.id); end $$;

/* A message arrived or the conversation was given back. True: the AI takes it. The reading starts when the customer has been quiet for a moment. */
create or replace function private.trade_sales_heard(v public.trade_conversations, d public.trade_docs) returns boolean language plpgsql security definer set search_path = public, private as $$
declare r public.trade_ai_sales := private.trade_sales_on(v.unit_id); n integer;
begin
  update public.trade_outbox set status = 'cancelled', error = 'The customer wrote again before this left', updated_at = clock_timestamp() where conversation_id = v.id and by_ai and kind in ('ask', 'confirm', 'followup') and status in ('queued', 'held'); get diagnostics n = row_count; if n > 0 and not exists (select 1 from public.trade_outbox where conversation_id = v.id and status = 'held') then perform private.trade_alert_clear(v.unit_id, 'approve:' || v.id); end if;
  update public.trade_jobs set status = 'cancelled', finished_at = clock_timestamp(), result = 'The customer wrote' where conversation_id = v.id and kind = 'follow' and status = 'queued';
  if r.unit_id is null or v.handler <> 'ai' then return false; end if;
  insert into public.trade_jobs(company_id, unit_id, kind, conversation_id, enquiry_id, dedupe_key, run_at) values (v.company_id, v.unit_id, 'read', v.id, d.id, 'read:' || gen_random_uuid(), clock_timestamp() + make_interval(secs => r.wait_seconds))
    on conflict (conversation_id) where kind = 'read' and status = 'queued' do update set run_at = least(excluded.run_at, trade_jobs.created_at + make_interval(secs => 5 * r.wait_seconds + 1)), enquiry_id = excluded.enquiry_id;   -- a customer who never stops writing is read all the same
  return true;
end $$;
/* An answer of the AI left: a reminder is planned, if the dealer wants reminders and the number of them is not used up. */
create or replace function private.trade_sales_sent(o public.trade_outbox) returns void language plpgsql security definer set search_path = public, private as $$
declare r public.trade_ai_sales; v public.trade_conversations; n integer;
begin
  if not o.by_ai or o.kind not in ('ask', 'confirm', 'quote', 'followup') then return; end if; r := private.trade_sales_on(o.unit_id); if r.unit_id is null or not r.follow_on then return; end if;
  select * into v from public.trade_conversations where id = o.conversation_id; select count(*) into n from public.trade_outbox where conversation_id = v.id and kind = 'followup' and status in ('sent', 'delivered', 'read', 'unsure') and created_at > coalesce(v.last_in_at, '-infinity'); if n >= r.follow_max then return; end if;
  insert into public.trade_jobs(company_id, unit_id, kind, conversation_id, enquiry_id, dedupe_key, run_at) values (v.company_id, v.unit_id, 'follow', v.id, v.enquiry_id, 'follow:' || o.id, private.trade_quiet(clock_timestamp() + make_interval(hours => r.follow_hours[least(n + 1, cardinality(r.follow_hours))]), r.quiet_from, r.quiet_to)) on conflict do nothing;
end $$;

/* A paper of the AI is approved: it goes to the customer in the conversation. False: the AI may not, and the dealer's ordinary rule applies. */
create function private.trade_sales_paper_ready(q public.trade_docs) returns boolean language plpgsql security definer set search_path = public, private as $$
declare v public.trade_conversations; d public.trade_docs; r public.trade_ai_sales; v_id uuid;
begin
  select * into v from public.trade_conversations where enquiry_id = q.parent_id and unit_id = q.unit_id for update; if not found or v.handler <> 'ai' or v.customer_id is distinct from q.customer_id then return false; end if; r := private.trade_sales_on(q.unit_id); if r.unit_id is null then return false; end if;
  select * into d from public.trade_docs where id = q.parent_id; v_id := private.trade_sales_send(r, v, 'quote', q.id, private.trade_sales_text(v, 'paper', d, q), 'paper:' || q.id); perform private.trade_sales_step(v, 'paper', 'ai', q.doc_no || ' is approved', q.id, v_id); return true;
end $$;
/* Earlier papers of the same enquiry end when the requirement changes, so only one can be agreed to. */
create function private.trade_sales_drop_papers(p_enquiry uuid) returns void language plpgsql security definer set search_path = public, private as $$
declare q record;
begin
  for q in select id, unit_id from public.trade_docs where parent_id = p_enquiry and doc_type in ('quotation', 'proforma') and status in ('draft', 'approval', 'approved', 'sent') and data ? 'ai_sales' loop
    update public.trade_approvals set status = 'cancelled' where doc_id = q.id and status = 'pending'; update public.trade_docs set status = 'cancelled', closed_at = clock_timestamp(), data = data || '{"replaced": true}'::jsonb where id = q.id; perform private.trade_alert_clear(q.unit_id, 'followup:' || q.id);
    update public.trade_outbox set status = 'cancelled', error = 'The customer changed the request', updated_at = clock_timestamp() where doc_id = q.id and by_ai and status in ('queued', 'held'); end loop;
end $$;

/* The customer's answer to a paper that was sent. True: it is dealt with. */
create function private.trade_sales_answer(r public.trade_ai_sales, v public.trade_conversations, d public.trade_docs) returns boolean language plpgsql security definer set search_path = public, private as $$
declare c private.trade_ctx := private.trade_sales_ctx(v.unit_id); q public.trade_docs; v_text text; v_first timestamptz; v_proven boolean; v_yes text; x jsonb; v_id uuid; v_order text;
begin
  select * into q from public.trade_docs where parent_id = d.id and doc_type in ('quotation', 'proforma') and status = 'sent' order by created_at desc limit 1 for update; if not found then return false; end if;
  select string_agg(body, E'\n' order by created_at), min(created_at), bool_and(verified) into v_text, v_first, v_proven from public.trade_messages m where m.conversation_id = v.id and m.direction = 'in' and m.created_at > coalesce(v.read_upto, '-infinity') and m.doc_id = d.id;
  if v_text is null or v_first <= coalesce((q.data #>> '{communications,-1,at}')::timestamptz, q.updated_at) or exists (select 1 from public.trade_message_files f join public.trade_messages m on m.id = f.message_id where m.conversation_id = v.id and m.created_at > coalesce(v.read_upto, '-infinity')) then return false; end if;
  v_yes := private.trade_sales_yes(v_text, q.doc_no); if v_yes is null then return false; end if;
  if q.valid_until < private.business_today() then perform private.trade_sales_person(v, 'The customer agrees, but ' || q.doc_no || ' has expired. Make a new one.'); return true; end if;
  if v_yes = 'weak' then
    if exists (select 1 from public.trade_outbox where conversation_id = v.id and kind = 'confirm' and doc_id = q.id) then perform private.trade_sales_person(v, 'The customer''s yes to ' || q.doc_no || ' stays unclear. Ask yourself.'); return true; end if;
    v_id := private.trade_sales_send(r, v, 'confirm', q.id, private.trade_sales_text(v, 'confirm', d, q), 'confirm:' || q.id); perform private.trade_sales_step(v, 'asked', 'ai', 'The yes was not clear', q.id, v_id); return true; end if;
  if not v_proven then perform private.trade_sales_person(v, 'The customer agrees to ' || q.doc_no || ' by email, but the sender is not proven. Check it.'); return true; end if;
  perform private.trade_cmd_order(c, 'quote.accept', jsonb_build_object('id', q.id, 'evidence', left('The customer wrote: ' || v_text, 300))); perform private.trade_sales_step(v, 'accepted', 'customer', v_text, q.id);
  if r.mode = 'autonomous' and r.order_on then
    begin
      perform set_config('trade.ai_sales', 'on', true); x := private.trade_cmd_order(c, 'quote.convert', jsonb_build_object('id', q.id)); perform set_config('trade.ai_sales', '', true); v_order := x ->> 'doc_no'; perform private.trade_sales_step(v, 'order', 'ai', x ->> 'message', (x ->> 'id')::uuid);
    exception when others then perform set_config('trade.ai_sales', '', true); perform private.trade_sales_step(v, 'order_failed', 'system', sqlerrm, q.id); perform private.trade_sales_wait(v, q.doc_no || ' is accepted, but the order could not be made: ' || left(sqlerrm, 300)); end;
  else perform private.trade_sales_wait(v, q.doc_no || ' is accepted. Make the order from it.'); end if;
  perform private.trade_sales_send(r, v, 'reply', q.id, private.trade_sales_text(v, 'thanks', d, q, v_order), 'thanks:' || q.id); return true;
end $$;

/* The model's reading becomes work. Whatever it says, every line is checked against the customer's own words and the dealer's own records. */
create function private.trade_sales_result(r public.trade_ai_sales, v public.trade_conversations, d public.trade_docs, p jsonb) returns text language plpgsql security definer set search_path = public, private as $$
declare c private.trade_ctx := private.trade_sales_ctx(v.unit_id); q public.trade_docs; v_intent text := coalesce(p ->> 'intent', 'UNKNOWN'); v_lines jsonb := coalesce(p -> 'lines', '[]'::jsonb); v_new text; x jsonb; e public.trade_docs; v_id uuid; v_no boolean;
begin
  if d.status in ('converted', 'lost', 'cancelled') then return 'The enquiry is finished'; end if;
  select string_agg(body, E'\n') into v_new from public.trade_messages where conversation_id = v.id and direction = 'in' and created_at > coalesce(v.read_upto, '-infinity');
  select * into q from public.trade_docs where parent_id = d.id and doc_type in ('quotation', 'proforma') and status in ('approval', 'approved', 'sent', 'accepted') order by created_at desc limit 1;
  if v_intent in ('CANCELLATION', 'REJECTION') and jsonb_array_length(v_lines) = 0 then
    v_no := v_new ~* '(\mcancel|not (needed|required|interested)|no (longer )?(need|requirement)|don.?t (need|want)|nahi+n? chah?i|रद्द|कैंसल|नहीं चाहिए|\mreject)';
    if not coalesce(v_no, false) or q.status = 'accepted' then perform private.trade_sales_person(v, 'The customer seems to say no. Read it yourself.'); return 'person'; end if;
    if q.id is not null then update public.trade_approvals set status = 'cancelled' where doc_id = q.id and status = 'pending'; if q.status = 'sent' then perform private.trade_cmd_order(c, 'quote.reject', jsonb_build_object('id', q.id, 'reason', left('The customer wrote: ' || v_new, 300))); else perform private.trade_sales_drop_papers(d.id); end if; end if;
    perform private.trade_cmd_enquiry(c, 'enquiry.close', jsonb_build_object('id', d.id, 'lost', true, 'reason', left('The customer wrote: ' || v_new, 300))); perform private.trade_sales_step(v, 'closed', 'customer', v_new, q.id);
    update public.trade_conversations set waiting = true where id = v.id; perform private.trade_alert(private.trade_system_ctx(v.unit_id), 'customer_message', v.site_id, d.id, coalesce(v.contact_name, v.contact) || ' said no', left(v_new, 300), 'talk:' || v.id); return 'closed'; end if;
  if v_intent = 'ACCEPTANCE' then perform private.trade_sales_person(v, case when q.id is null then 'The customer agrees to something, but no proforma was sent.' else 'The customer''s answer to ' || q.doc_no || ' is not a clear yes. Read it yourself.' end); return 'person'; end if;
  if jsonb_array_length(v_lines) = 0 then
    if exists (select 1 from public.trade_message_files f join public.trade_messages m on m.id = f.message_id where m.conversation_id = v.id and m.created_at > coalesce(v.read_upto, '-infinity') and f.status in ('person', 'refused', 'failed')) and not exists (select 1 from public.trade_outbox where conversation_id = v.id and dedupe_key = 'ai:file:' || d.id) then
      v_id := private.trade_sales_send(r, v, 'ask', d.id, private.trade_sales_text(v, 'file', d, null), 'file:' || d.id); perform private.trade_sales_step(v, 'asked', 'ai', 'The file cannot be read by itself', d.id, v_id); return 'asked'; end if;
    perform private.trade_sales_person(v, 'The message holds no material requirement. Answer it yourself.'); return 'person'; end if;
  if q.status = 'accepted' and v_intent <> 'NEW_ENQUIRY' then perform private.trade_sales_person(v, 'The customer wants to change ' || q.doc_no || ', which is already accepted.'); return 'person'; end if;

  if d.status = 'quoted' and v_intent = 'NEW_ENQUIRY' then
    -- Something new after the paper: an enquiry of its own, so the paper stays as it is.
    e := private.trade_doc_new(c, 'enquiry', d.site_id, 'received', jsonb_strip_nulls(jsonb_build_object('customer_id', v.customer_id, 'party_name', d.party_name, 'party_phone', d.party_phone, 'source_kind', v.channel, 'data', jsonb_build_object('entry', 'message', 'conversation_id', v.id))));
    update public.trade_messages set doc_id = e.id where conversation_id = v.id and direction = 'in' and created_at > coalesce(v.read_upto, '-infinity'); update public.trade_conversations set enquiry_id = e.id where id = v.id returning * into v; d := e;
  elsif exists (select 1 from public.trade_doc_lines where doc_id = d.id and data ->> 'by' = 'staff') then perform private.trade_sales_person(v, 'A person already corrected the lines of ' || d.doc_no || '. Read the new message yourself.'); return 'person';
  elsif d.status = 'quoted' then perform private.trade_sales_drop_papers(d.id); if exists (select 1 from public.trade_docs where parent_id = d.id and doc_type in ('quotation', 'proforma') and status in ('approval', 'approved', 'sent')) then perform private.trade_sales_person(v, 'The customer changes ' || d.doc_no || ', and a person made its paper. Read it yourself.'); return 'person'; end if;
    update public.trade_docs set status = 'reading' where id = d.id returning * into d; end if;

  perform private.trade_sales_step(v, 'lines', 'ai', case jsonb_array_length(v_lines) when 1 then 'One line read' else jsonb_array_length(v_lines) || ' lines read' end, d.id);   -- first: the trigger that plans the paper looks for it
  x := private.trade_cmd_enquiry(c, 'enquiry.lines', jsonb_build_object('id', d.id, 'entry', 'ai', 'language', p -> 'language', 'intent', v_intent, 'lines', v_lines)); select * into d from public.trade_docs where id = d.id;
  if d.status = 'clarification' then
    if (select count(*) from public.trade_outbox where conversation_id = v.id and kind = 'ask' and doc_id = d.id) >= 3 then perform private.trade_sales_person(v, 'Three questions did not make ' || d.doc_no || ' clear. Call the customer.'); return 'person'; end if;
    v_id := private.trade_sales_send(r, v, 'ask', d.id, private.trade_sales_text(v, 'ask', d, null), 'ask:' || d.id || ':' || (select count(*) from public.trade_outbox where conversation_id = v.id and kind = 'ask' and doc_id = d.id)); perform private.trade_sales_step(v, 'asked', 'ai', null, d.id, v_id); return 'asked';
  elsif d.status = 'stock_exception' then perform private.trade_sales_wait(v, d.doc_no || ': there is not enough stock. Accept a back order or change the lines; then the AI goes on.'); return 'staff';
  elsif d.customer_id is null then perform private.trade_sales_wait(v, d.doc_no || ' is complete. Choose or add the customer; then the AI goes on.'); return 'staff'; end if;
  return 'ready';   -- the trigger below planned the paper
end $$;
/* As soon as an enquiry of a conversation is complete and has a customer, its paper is made: also when a person removed the last obstacle. */
create function private.trade_sales_ready() returns trigger language plpgsql security definer set search_path = public, private as $$
declare v public.trade_conversations; r public.trade_ai_sales;
begin
  if new.doc_type = 'proforma' and new.data ? 'ai_sales' and old.status = 'approval' and new.status = 'draft' and exists (select 1 from public.trade_approvals where doc_id = new.id and status = 'rejected') then
    select * into v from public.trade_conversations where enquiry_id = new.parent_id and handler = 'ai'; if found then perform private.trade_sales_person(v, new.doc_no || ' was not approved: ' || coalesce((select decision_note from public.trade_approvals where doc_id = new.id and status = 'rejected' order by decided_at desc limit 1), 'no reason given')); end if; return null; end if;
  if new.doc_type = 'proforma' and new.status = 'converted' and old.status <> 'converted' then perform private.trade_alert_clear(new.unit_id, 'person:' || t.id) from public.trade_conversations t where t.enquiry_id = new.parent_id and t.handler = 'ai'; return null; end if;
  if new.doc_type <> 'enquiry' or new.status <> 'ready' or new.customer_id is null or (old.status = 'ready' and old.customer_id is not null) then return null; end if;
  select * into v from public.trade_conversations where enquiry_id = new.id and handler = 'ai'; if not found then return null; end if; r := private.trade_sales_on(new.unit_id); if r.unit_id is null or not exists (select 1 from public.trade_ai_steps where conversation_id = v.id and step = 'lines' and enquiry_id = new.id) then return null; end if;
  insert into public.trade_jobs(company_id, unit_id, kind, conversation_id, enquiry_id, dedupe_key) values (new.company_id, new.unit_id, 'paper', v.id, new.id, 'paper:' || gen_random_uuid()); perform private.trade_alert_clear(new.unit_id, 'person:' || v.id); return null;
end $$;
create trigger zzz_trade_sales_ready after update of status, customer_id on public.trade_docs for each row execute function private.trade_sales_ready();

/* A person has the conversation: nothing of the AI waits for approval there any more, and nothing is planned. */
create function private.trade_sales_taken() returns trigger language plpgsql security definer set search_path = public, private as $$
begin
  perform private.trade_alert_clear(new.unit_id, 'approve:' || new.id); update public.trade_jobs set status = 'cancelled', finished_at = clock_timestamp(), result = 'A person has the conversation' where conversation_id = new.id and kind <> 'file' and status = 'queued'; return null;
end $$;
create trigger zzz_trade_sales_taken after update of handler on public.trade_conversations for each row when (new.handler = 'person' and old.handler <> 'person') execute function private.trade_sales_taken();

create function private.trade_sales_paper(v public.trade_conversations, d public.trade_docs) returns text language plpgsql security definer set search_path = public, private as $$
declare c private.trade_ctx := private.trade_sales_ctx(v.unit_id); x jsonb;
begin
  if d.status <> 'ready' or d.customer_id is null then return 'It is no longer complete'; end if; perform private.trade_sales_drop_papers(d.id);
  -- The checklist is a person's word; the AI never ticks it. Where the dealer enforces it, a person makes the paper.
  perform set_config('trade.ai_sales', 'on', true); x := private.trade_cmd_enquiry(c, 'enquiry.quote', jsonb_build_object('id', d.id, 'reason', 'Read by the AI from the customer''s message')); perform set_config('trade.ai_sales', '', true);
  if x ->> 'status' = 'approval' then perform private.trade_sales_step(v, 'price_approval', 'ai', x ->> 'message', (x ->> 'id')::uuid); end if; return x ->> 'message';
end $$;
create function private.trade_sales_follow(r public.trade_ai_sales, v public.trade_conversations, d public.trade_docs) returns text language plpgsql security definer set search_path = public, private as $$
declare q public.trade_docs; n integer; v_id uuid;
begin
  select * into q from public.trade_docs where parent_id = d.id and doc_type in ('quotation', 'proforma') and status = 'sent' and valid_until >= private.business_today() order by created_at desc limit 1;
  if not r.follow_on or v.last_in_at > coalesce(v.last_out_at, '-infinity') or not (d.status = 'clarification' or q.id is not null) then return 'No longer needed'; end if;
  select count(*) into n from public.trade_outbox where conversation_id = v.id and kind = 'followup' and created_at > coalesce(v.last_in_at, '-infinity'); if n >= r.follow_max then return 'The number of reminders is used up'; end if;
  v_id := private.trade_sales_send(r, v, 'followup', coalesce(q.id, d.id), private.trade_sales_text(v, 'followup', d, q), 'followup:' || d.id || ':' || (select count(*) from public.trade_outbox where conversation_id = v.id and kind = 'followup')); perform private.trade_sales_step(v, 'follow_up', 'ai', null, coalesce(q.id, d.id), v_id); return 'Reminder';
end $$;

-- ------------------------------------------------------------------ the server's worker
create function private.trade_sales_done(p_id uuid, p_status text, p_result text) returns void language sql security definer set search_path = public, private as $$ update public.trade_jobs set status = p_status, result = left(p_result, 300), finished_at = clock_timestamp(), lease_until = null, lease_key = null where id = p_id $$;
create function private.trade_sales_failed(j public.trade_jobs, v public.trade_conversations, p_error text, p_final boolean) returns void language plpgsql security definer set search_path = public, private as $$
begin
  if p_final or j.attempts >= 5 then update public.trade_jobs set status = 'failed', error = left(p_error, 500), finished_at = clock_timestamp(), lease_until = null, lease_key = null where id = j.id; perform private.trade_sales_step(v, 'failed', 'system', p_error); perform private.trade_sales_person(v, case j.kind when 'read' then 'The AI could not read the message: ' else 'The AI could not go on: ' end || left(p_error, 400));
  -- A newer reading already waits: it reads everything, so this one needs no second try.
  elsif j.kind = 'read' and exists (select 1 from public.trade_jobs where conversation_id = j.conversation_id and kind = 'read' and status = 'queued' and id <> j.id) then perform private.trade_sales_done(j.id, 'cancelled', 'A newer message is read instead');
  else update public.trade_jobs set status = 'queued', error = left(p_error, 500), lease_until = null, lease_key = null, run_at = clock_timestamp() + make_interval(mins => (2 ^ least(j.attempts, 6))::integer) where id = j.id; end if;
end $$;
/* Hands out what the model has to read and does everything else itself. A conversation is locked before its job, as everywhere. */
create function private.trade_sales_claim(p jsonb) returns jsonb language plpgsql security definer set search_path = public, private as $$
declare z record; j public.trade_jobs; v public.trade_conversations; d public.trade_docs; r public.trade_ai_sales; v_out jsonb := '[]'::jsonb; v_msgs jsonb; v_upto timestamptz; n integer;
begin
  for z in select x.id, x.conversation_id from public.trade_jobs x where x.kind in ('read', 'paper', 'follow') and ((x.status = 'queued' and x.run_at <= clock_timestamp()) or (x.status = 'running' and x.lease_until < clock_timestamp())) order by x.run_at limit greatest(1, least(coalesce((p ->> 'limit')::integer, 5), 20)) loop
    select * into v from public.trade_conversations where id = z.conversation_id for update skip locked; if not found then continue; end if;
    select * into j from public.trade_jobs where id = z.id and ((status = 'queued' and run_at <= clock_timestamp()) or (status = 'running' and lease_until < clock_timestamp())) for update skip locked; if not found then continue; end if;
    if j.status = 'running' then perform private.trade_sales_failed(j, v, 'The reading did not come back', false); continue; end if;
    r := private.trade_sales_on(j.unit_id); if r.unit_id is null or v.handler <> 'ai' or v.stopped_at is not null then perform private.trade_sales_done(j.id, 'cancelled', 'The AI is off here'); continue; end if;
    select * into d from public.trade_docs where id = v.enquiry_id for update; update public.trade_jobs set attempts = attempts + 1, started_at = clock_timestamp() where id = j.id returning * into j;
    begin
      if j.kind = 'paper' then perform private.trade_sales_done(j.id, 'done', private.trade_sales_paper(v, d)); continue; elsif j.kind = 'follow' then perform private.trade_sales_done(j.id, 'done', private.trade_sales_follow(r, v, d)); continue; end if;
      select max(created_at) into v_upto from public.trade_messages where conversation_id = v.id and direction = 'in'; if v_upto is null or v_upto <= v.read_upto then perform private.trade_sales_done(j.id, 'done', 'Nothing new'); continue; end if;
      if exists (select 1 from public.trade_message_files f join public.trade_messages m on m.id = f.message_id where m.conversation_id = v.id and f.status = 'waiting' and f.created_at > now() - interval '10 minutes') then update public.trade_jobs set run_at = clock_timestamp() + interval '30 seconds', attempts = attempts - 1 where id = j.id; continue; end if;
      if private.trade_sales_answer(r, v, d) then update public.trade_conversations set read_upto = v_upto where id = v.id; perform private.trade_sales_done(j.id, 'done', 'An answer to the paper'); continue; end if;
      if not coalesce((p ->> 'model')::boolean, false) then insert into public.trade_ai_runs(company_id, unit_id, doc_id, purpose, model, outcome) values (j.company_id, j.unit_id, d.id, 'extraction', 'none', 'not_configured'); perform private.trade_sales_failed(j, v, 'The AI service is not configured on this server', true); continue; end if;
      update public.trade_jobs set status = 'running', upto = v_upto, lease_until = clock_timestamp() + interval '4 minutes', lease_key = gen_random_uuid() where id = j.id returning * into j;
      select jsonb_agg(jsonb_build_object('direction', m.direction, 'body', m.body, 'files', (select coalesce(jsonb_agg(f.body order by f.created_at, f.id), '[]'::jsonb) from public.trade_message_files f where f.message_id = m.id and f.status = 'read')) order by m.created_at) into v_msgs from (select * from public.trade_messages where doc_id = d.id order by created_at desc limit 20) m;
      -- Only the words of this conversation and the numbers of lines already noted. No price, no stock, no name, nothing of another customer.
      v_out := v_out || jsonb_build_object('id', j.id, 'lease', j.lease_key, 'unit_id', j.unit_id, 'messages', v_msgs, 'existing', (select coalesce(jsonb_agg(jsonb_build_object('description', coalesce(l.description, ''), 'section', coalesce(l.data ->> 'section', w.sku), 'qty', l.qty::text, 'uom', l.uom, 'length', trim_scale(l.length_mm)::text, 'length_unit', case when l.length_mm is not null then 'mm' end, 'finish', l.data ->> 'finish', 'colour', l.data ->> 'colour', 'note', l.data ->> 'note') order by l.line_no), '[]'::jsonb) from public.trade_doc_lines l left join public.trade_products w on w.id = l.product_id where l.doc_id = d.id));
    exception when others then
      perform set_config('trade.ai_sales', '', true); perform private.trade_sales_failed(j, v, sqlerrm, sqlstate in ('22023', '23514', '42501', 'P0001', '23505')); end;
  end loop;
  return v_out;
end $$;
/* The names near the section numbers a customer wrote, for spelling only. */
create function private.trade_sales_names(p_unit uuid, p_terms jsonb) returns jsonb language sql stable security definer set search_path = public, private as $$
  select coalesce(jsonb_agg(to_jsonb(x)), '[]'::jsonb) from (select distinct q.sku section, q.name, q.finish from public.trade_products q left join public.trade_product_aliases a on a.product_id = q.id join lateral (select private.trade_norm(t) n from jsonb_array_elements_text(p_terms) t) t on length(t.n) >= 2 and (private.trade_norm(q.sku) like t.n || '%' or a.alias_norm = t.n) where q.unit_id = p_unit and q.is_active order by 1 limit 40) x $$;
create function private.trade_sales_back(p_command text, p jsonb) returns jsonb language plpgsql security definer set search_path = public, private as $$
declare j public.trade_jobs; v public.trade_conversations; d public.trade_docs; r public.trade_ai_sales; w jsonb := coalesce(p -> 'run', '{}'::jsonb); v_was text;
begin
  select * into v from public.trade_conversations where id = (select conversation_id from public.trade_jobs where id = (p ->> 'id')::uuid) for update; select * into j from public.trade_jobs where id = (p ->> 'id')::uuid and status = 'running' and lease_key = (p ->> 'lease')::uuid for update; if not found then return '{"ok": false}'::jsonb; end if;
  if p_command = 'sales.names' then return private.trade_sales_names(j.unit_id, coalesce(p -> 'terms', '[]'::jsonb)); end if;
  insert into public.trade_ai_runs(company_id, unit_id, doc_id, purpose, model, provider_request_id, outcome, error_class, duration_ms, prompt_tokens, completion_tokens, retries) values (j.company_id, j.unit_id, j.enquiry_id, 'extraction', left(coalesce(w ->> 'model', 'unknown'), 120), left(w ->> 'provider_request_id', 200), coalesce(w ->> 'outcome', 'provider_error'), left(w ->> 'error_class', 60), (w ->> 'duration_ms')::integer, (w ->> 'prompt_tokens')::integer, (w ->> 'completion_tokens')::integer, coalesce((w ->> 'retries')::integer, 0));
  if p_command = 'sales.fail' then perform private.trade_sales_failed(j, v, coalesce(p ->> 'error', 'No answer'), coalesce((p ->> 'final')::boolean, false)); return '{"ok": true}'::jsonb; end if;
  -- While the model was reading: stopped, taken over, or the customer went on writing. Then this reading counts for nothing.
  r := private.trade_sales_on(j.unit_id); if r.unit_id is null or v.handler <> 'ai' or v.stopped_at is not null then perform private.trade_sales_done(j.id, 'cancelled', 'The AI is off here'); return '{"ok": true, "used": false}'::jsonb; end if;
  if exists (select 1 from public.trade_messages where conversation_id = v.id and direction = 'in' and created_at > j.upto) then perform private.trade_sales_done(j.id, 'cancelled', 'A newer message is read instead'); return '{"ok": true, "used": false}'::jsonb; end if;
  select * into d from public.trade_docs where id = v.enquiry_id for update; perform private.trade_sales_step(v, 'read', 'ai', concat_ws(', ', p ->> 'intent', p ->> 'language'), d.id);
  begin v_was := private.trade_sales_result(r, v, d, p); update public.trade_conversations set read_upto = j.upto where id = v.id; perform private.trade_sales_done(j.id, 'done', v_was);
  exception when others then perform private.trade_sales_failed(j, v, sqlerrm, sqlstate in ('22023', '23514', '42501', 'P0001', '23505')); end;
  return jsonb_build_object('ok', true, 'used', true, 'result', v_was);
end $$;

-- ------------------------------------------------------------------ what people do
create function private.trade_cmd_sales(c private.trade_ctx, p_command text, p jsonb) returns jsonb language plpgsql security definer set search_path = public, private as $$
declare r public.trade_ai_sales; o public.trade_outbox; v public.trade_conversations; v_hours integer[]; v_text text; n integer;
begin
  select * into r from public.trade_ai_sales where unit_id = c.unit_id for update;
  if p_command = 'ai.rules' then
    if not c.super then raise exception 'Only the dealer''s administrator changes how the AI works' using errcode = '42501'; end if; if coalesce(p ->> 'mode', '') not in ('simulation', 'supervised', 'autonomous') then raise exception 'Choose how the AI works' using errcode = '22023'; end if;
    if coalesce((p ->> 'is_on')::boolean, false) and not private.trade_ai_allowed(c.unit_id) then raise exception 'AI reading is switched off, or Omalco has not allowed external AI. Switch that on first.' using errcode = '23514'; end if;
    v_text := coalesce(private.trade_txt(p, 'follow_hours', 'Hours until each reminder', 1, 40, false), '24, 72'); if v_text !~ '^\s*[0-9]{1,3}(\s*,\s*[0-9]{1,3}){0,4}\s*$' then raise exception 'Write the hours like 24, 72' using errcode = '22023'; end if; select array_agg(btrim(a.y)::integer order by a.i) into v_hours from regexp_split_to_table(v_text, ',') with ordinality a(y, i); if 1 > any(v_hours) or 720 < any(v_hours) then raise exception 'A reminder comes after 1 to 720 hours' using errcode = '22023'; end if;
    update public.trade_ai_sales set is_on = coalesce((p ->> 'is_on')::boolean, false), mode = p ->> 'mode', reply_on = coalesce((p ->> 'reply_on')::boolean, false), paper_on = coalesce((p ->> 'paper_on')::boolean, false), order_on = coalesce((p ->> 'order_on')::boolean, false), wait_seconds = coalesce(private.trade_num(p, 'wait_seconds', 'Seconds to wait', 0, 3600, false), 90)::integer, follow_on = coalesce((p ->> 'follow_on')::boolean, false), follow_max = coalesce(private.trade_num(p, 'follow_max', 'Number of reminders', 1, 5, false), 2)::integer, follow_hours = v_hours,
      quiet_from = coalesce(private.trade_num(p, 'quiet_from', 'Quiet from', 0, 23, false), 21)::integer, quiet_to = coalesce(private.trade_num(p, 'quiet_to', 'Quiet until', 0, 23, false), 9)::integer, changed_by = c.actor_id, changed_at = clock_timestamp() where unit_id = c.unit_id returning * into r;
    -- What is no longer allowed to leave by itself waits for a person from this moment.
    update public.trade_outbox set status = 'held', updated_at = clock_timestamp() where unit_id = c.unit_id and by_ai and decided_by is null and status = 'queued' and (not r.is_on or private.trade_sales_gate(r, case kind when 'quote' then 'paper' else 'reply' end) <> 'queued');
    return '{"message": "Saved"}'::jsonb;
  elsif p_command = 'ai.stop' then
    perform private.trade_need(c, 'ai'); if r.stopped then raise exception 'It is already stopped' using errcode = '23514'; end if; update public.trade_ai_sales set stopped = true, stopped_by = c.actor_id, stopped_at = clock_timestamp() where unit_id = c.unit_id;
    update public.trade_outbox set status = 'held', decided_by = null, decided_at = null, updated_at = clock_timestamp() where unit_id = c.unit_id and by_ai and status = 'queued'; get diagnostics n = row_count; update public.trade_jobs set status = 'cancelled', finished_at = clock_timestamp(), result = 'The AI was stopped' where unit_id = c.unit_id and kind <> 'file' and status = 'queued';
    return jsonb_build_object('held', n, 'message', 'The AI is stopped. Nothing of it leaves any more.');
  elsif p_command = 'ai.start' then
    if not c.super then raise exception 'Only the dealer''s administrator starts it again' using errcode = '42501'; end if; if not r.stopped then raise exception 'It is not stopped' using errcode = '23514'; end if; update public.trade_ai_sales set stopped = false, stopped_by = null, stopped_at = null where unit_id = c.unit_id; return '{"message": "The AI works again. What was held still waits for approval."}'::jsonb;
  end if;
  select * into o from public.trade_outbox where unit_id = c.unit_id and id = private.trade_uid(p, 'id', 'a message') and by_ai for update; if not found then raise exception 'Choose a message of the AI' using errcode = '42501'; end if; select * into v from public.trade_conversations where id = o.conversation_id; if not v.site_id = any(private.trade_sites_visible(c)) then raise exception 'That conversation is not available to you' using errcode = '42501'; end if; perform private.trade_need(c, 'ai_send', v.site_id);
  if o.status <> 'held' then raise exception 'This message is not waiting for approval' using errcode = '23514'; end if;
  if p_command = 'ai.discard' then
    update public.trade_outbox set status = 'cancelled', error = 'Not approved by ' || c.actor_name, decided_by = c.actor_id, decided_at = clock_timestamp(), updated_at = clock_timestamp() where id = o.id; if not exists (select 1 from public.trade_outbox where conversation_id = v.id and status = 'held') then perform private.trade_alert_clear(c.unit_id, 'approve:' || v.id); end if; perform private.trade_sales_step(v, 'discarded', 'person', private.trade_txt(p, 'reason', 'Reason', 3, 300, false), o.doc_id, o.id, c.actor_id); perform private.trade_sales_person(v, 'The message of the AI was not approved. Answer yourself.'); return '{"message": "Not sent. The conversation waits for a person."}'::jsonb;
  elsif p_command = 'ai.approve' then
    if r.stopped then raise exception 'The AI is stopped. Start it again, or answer yourself.' using errcode = '23514'; end if; v_text := private.trade_talk_stale(o); if v_text is not null then raise exception '%', v_text using errcode = '23514'; end if;
    v_text := private.trade_txt(p, 'text', 'Message', 1, case o.kind when 'quote' then 1000 else 4000 end, false); if o.kind in ('quote', 'confirm') and v_text is not null and strpos(v_text, (select doc_no from public.trade_docs where id = o.doc_id)) = 0 then raise exception 'Keep the number of the document in the message' using errcode = '22023'; end if;
    update public.trade_outbox set status = 'queued', body = coalesce(v_text, body), decided_by = c.actor_id, decided_at = clock_timestamp(), next_attempt_at = clock_timestamp(), updated_at = clock_timestamp() where id = o.id; if not exists (select 1 from public.trade_outbox where conversation_id = v.id and status = 'held') then perform private.trade_alert_clear(c.unit_id, 'approve:' || v.id); end if; perform private.trade_sales_step(v, 'approved', 'person', case when v_text is not null and v_text <> o.body then 'With another text' end, o.doc_id, o.id, c.actor_id); return '{"message": "Approved. It is on its way."}'::jsonb;
  end if;
  raise exception 'Unknown command' using errcode = '22023';
end $$;

create function private.trade_steps_json(p_unit uuid, p_talk uuid, p_sites uuid[], p_limit integer, p_offset integer) returns jsonb language sql stable security definer set search_path = public, private as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', z.id, 'step', z.step, 'actor', z.actor, 'by', (select full_name from public.app_users where id = z.actor_id), 'note', z.note, 'at', z.created_at, 'conversation_id', z.conversation_id, 'name', coalesce(z.contact_name, z.contact), 'doc_id', z.doc_id, 'doc_no', (select doc_no from public.trade_docs where id = z.doc_id)) order by z.created_at desc, z.id), '[]'::jsonb) from (select s.*, v.contact, v.contact_name from public.trade_ai_steps s join public.trade_conversations v on v.id = s.conversation_id where s.unit_id = p_unit and (p_talk is null or s.conversation_id = p_talk) and v.site_id = any(p_sites) order by s.created_at desc, s.id limit p_limit offset p_offset) z $$;
create function private.trade_sales_state(p_unit uuid) returns text language sql stable security definer set search_path = public, private as $$ select case when not private.trade_ai_allowed(p_unit) then 'not_allowed' when not r.is_on then 'off' when r.stopped then 'stopped' else r.mode end from public.trade_ai_sales r where r.unit_id = p_unit $$;
create function private.trade_read_sales(c private.trade_ctx, p_sites uuid[], p jsonb) returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare r public.trade_ai_sales; v_mine uuid[]; v_page integer := greatest(1, least(coalesce((p ->> 'page')::integer, 1), 100000)); v_held integer := greatest(1, least(coalesce((p ->> 'held')::integer, 1), 100000)); v_from timestamptz := now() - interval '30 days';
begin
  if not (private.trade_can(c, 'ai') or private.trade_can(c, 'ai_send')) then raise exception 'Your role at this dealer does not allow this' using errcode = '42501'; end if;
  select coalesce(array_agg(y), '{}') into v_mine from unnest(p_sites) y where private.trade_can(c, 'quote', y); select * into r from public.trade_ai_sales where unit_id = c.unit_id;
  return jsonb_build_object('state', private.trade_sales_state(c.unit_id), 'can_set', c.super, 'can_stop', private.trade_can(c, 'ai'), 'can_send', private.trade_can(c, 'ai_send'), 'channel', exists (select 1 from public.trade_channels where unit_id = c.unit_id and is_active),
    'rules', to_jsonb(r) - 'company_id' - 'unit_id' - 'stopped_by' - 'changed_by' || jsonb_build_object('stopped_by', (select full_name from public.app_users where id = r.stopped_by), 'changed_by', (select full_name from public.app_users where id = r.changed_by)),
    'now', (select jsonb_build_object('working', (select count(*) from public.trade_jobs j where j.unit_id = c.unit_id and j.kind <> 'file' and j.status in ('queued', 'running') and j.conversation_id = any(array_agg(v.id))), 'person', count(*) filter (where v.handler = 'person' and v.waiting), 'held', (select count(*) from public.trade_outbox o where o.unit_id = c.unit_id and o.by_ai and o.status = 'held' and o.conversation_id = any(array_agg(v.id))), 'unsure', (select count(*) from public.trade_outbox o where o.unit_id = c.unit_id and o.status = 'unsure' and o.conversation_id = any(array_agg(v.id)))) from public.trade_conversations v where v.unit_id = c.unit_id and v.site_id = any(v_mine)),
    'month', (select jsonb_build_object('enquiries', count(*) filter (where d.doc_type = 'enquiry' and d.data ? 'conversation_id'), 'papers', count(*) filter (where d.doc_type = 'proforma' and d.data ? 'ai_sales' and not d.data ? 'replaced'), 'accepted', count(*) filter (where d.doc_type = 'proforma' and d.data ? 'ai_sales' and d.status in ('accepted', 'converted')), 'orders', count(*) filter (where d.doc_type = 'order' and d.data ? 'ai_sales'), 'open_value', coalesce(sum(d.grand_total) filter (where d.doc_type = 'proforma' and d.data ? 'ai_sales' and d.status in ('approved', 'sent')), 0), 'accepted_value', coalesce(sum(d.grand_total) filter (where d.doc_type = 'proforma' and d.data ? 'ai_sales' and d.status in ('accepted', 'converted')), 0)) from public.trade_docs d where d.unit_id = c.unit_id and d.created_at > v_from and d.site_id = any(v_mine) and d.doc_type in ('enquiry', 'proforma', 'order'))
      || (select jsonb_build_object('runs', count(*), 'failed', count(*) filter (where outcome not in ('valid', 'repaired'))) from public.trade_ai_runs where unit_id = c.unit_id and created_at > v_from),
    'held', (select jsonb_build_object('total', (select count(*) from public.trade_outbox o join public.trade_conversations v on v.id = o.conversation_id where o.unit_id = c.unit_id and o.by_ai and o.status = 'held' and v.site_id = any(v_mine)), 'page', v_held, 'size', 10, 'rows', coalesce(jsonb_agg(jsonb_build_object('id', z.id, 'kind', z.kind, 'text', z.body, 'to', coalesce(z.party_name, z.phone, z.email), 'channel', z.channel, 'at', z.created_at, 'conversation_id', z.conversation_id, 'doc_id', z.doc_id, 'doc_no', (select doc_no from public.trade_docs where id = z.doc_id)) order by z.created_at), '[]'::jsonb)) from (select o.* from public.trade_outbox o join public.trade_conversations v on v.id = o.conversation_id where o.unit_id = c.unit_id and o.by_ai and o.status = 'held' and v.site_id = any(v_mine) order by o.created_at limit 10 offset (v_held - 1) * 10) z),
    'steps', jsonb_build_object('total', (select count(*) from public.trade_ai_steps s join public.trade_conversations v on v.id = s.conversation_id where s.unit_id = c.unit_id and v.site_id = any(v_mine)), 'page', v_page, 'size', 10, 'rows', private.trade_steps_json(c.unit_id, null, v_mine, 10, (v_page - 1) * 10)));
end $$;

-- ------------------------------------------------------------------ connections
do $$ declare x text[]; v_def text; v_hits integer; begin
  foreach x slice 1 in array array[
    ['public.trade_command', E'    when split_part(p_command, ''.'', 1) = ''dealer'' then', E'    when p_command in (''ai.rules'', ''ai.stop'', ''ai.start'', ''ai.approve'', ''ai.discard'') then private.trade_cmd_sales(c, p_command, p)\n    when split_part(p_command, ''.'', 1) = ''dealer'' then'],
    ['public.trade_read', E'  case p_view\n  when ''context'' then', E'  if p_view = ''ai.sales'' then return private.trade_read_sales(c, v_sites, p); end if;\n  case p_view\n  when ''context'' then'],
    ['public.trade_read', E'''mine'', z.requested_by = c.actor_id, ''can_decide'', z.status = ''pending'' and z.requested_by <> c.actor_id and', E'''mine'', z.requested_by = c.actor_id and not z.by_ai, ''can_decide'', z.status = ''pending'' and (z.by_ai or z.requested_by <> c.actor_id) and'],
    ['public.trade_read', E'''requested_by'', u.full_name, ''requested_at'', z.requested_at, ''expires_at''', E'''requested_by'', case when z.by_ai then ''AI sales'' else u.full_name end, ''requested_at'', z.requested_at, ''expires_at'''],
    ['private.trade_cmd_approval', E'if a.requested_by = c.actor_id then', E'if a.requested_by = c.actor_id and not a.by_ai then'],
    ['private.trade_message_doc', E'begin\n', E'begin\n  if new.data ? ''ai_sales'' and new.doc_type in (''quotation'', ''proforma'') and new.status = ''approved'' and (tg_op = ''INSERT'' or old.status is distinct from new.status) and private.trade_sales_paper_ready(new) then return null; end if;\n'],
    -- An alert about a conversation opens the conversation.
    ['private.trade_alert_link', E'case when p_event = ''floor_problem''', E'case when p_event in (''customer_message'', ''sales_person'', ''sales_approve'') then ''/ims/inbox/'' || split_part(p_key, '':'', 2) when p_event = ''message_unsure'' then ''/ims/messages?status=unsure'' when p_event = ''floor_problem'''],
    ['public.trade_inbox_worker', E'  if p_command = ''receive'' then return private.trade_inbox_receive(p);', E'  if p_command = ''receive'' then return private.trade_inbox_receive(p);\n  elsif p_command = ''sales.claim'' then return private.trade_sales_claim(p); elsif p_command in (''sales.names'', ''sales.result'', ''sales.fail'') then return private.trade_sales_back(p_command, p);'],
    ['private.trade_read_chat', E'      ''messages'', r, ''total'', n,', E'      ''ai'', private.trade_sales_state(v.unit_id), ''can_send'', private.trade_can(c, ''ai_send'', v.site_id), ''steps'', private.trade_steps_json(v.unit_id, v.id, p_sites, 20, 0),\n      ''messages'', r, ''total'', n,'],
    ['private.trade_read_service', E'where x.unit_id = c.unit_id and (d.id is null or d.site_id = any(p_sites))', E'left join public.trade_conversations h on h.id = x.conversation_id where x.unit_id = c.unit_id and coalesce(h.site_id, d.site_id, p_sites[1]) = any(p_sites)'],
    ['private.trade_read_service', E'x.party_name, x.phone, d.doc_no', E'x.party_name, x.phone, x.email, d.doc_no'],
    ['private.trade_read_service', E'''phone'', z.phone, ''status'', z.status,', E'''phone'', z.phone, ''email'', z.email, ''channel'', z.channel, ''conversation_id'', z.conversation_id, ''by_ai'', z.by_ai, ''status'', z.status,'],
    ['private.trade_cmd_dealer', E'''trade_channels'',', E'''trade_channels'', ''trade_ai_sales'',']] loop
    select replace(pg_get_functiondef(p.oid), chr(13), '') into strict v_def from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname || '.' || p.proname = x[1]; v_hits := (length(v_def) - length(replace(v_def, x[2], ''))) / length(x[2]);
    if v_hits <> 1 then raise exception 'The function % is not the expected one (%): %', x[1], v_hits, left(x[2], 80); end if; execute replace(v_def, x[2], x[3]); end loop; end $$;

do $$ declare t text; f record; r record; begin
  foreach t in array array['trade_ai_sales', 'trade_ai_steps'] loop execute format('alter table public.%I enable row level security', t); execute format('revoke all on public.%I from public, anon, authenticated, service_role', t); end loop;
  create trigger zz_trade_history after insert or update or delete on public.trade_ai_sales for each row execute function private.audit_row_change('trade');   -- who changed the rules, who stopped it
  create trigger a_trade_immutable before update or delete on public.trade_ai_steps for each row execute function private.fs_guard_append_only();
  for f in select p.oid::regprocedure sig from pg_proc p where p.pronamespace = 'private'::regnamespace and p.proname like 'trade\_%' loop execute format('revoke all on function %s from public, anon, authenticated, service_role', f.sig); end loop;
  for r in select * from private.p16_unindexed_business_fks() where table_name like 'trade\_%' order by 1, 2 loop
    execute format('create index if not exists %I on public.%I (%s)', left(r.table_name, 44) || '_p16fk_' || left(md5(r.constraint_name), 8), r.table_name, (select string_agg(quote_ident(col), ', ') from unnest(r.columns) col)); end loop; end $$;
commit;
