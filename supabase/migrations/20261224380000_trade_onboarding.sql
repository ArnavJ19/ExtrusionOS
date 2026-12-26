-- Dealer inventory system (9): onboarding.
--   * A dealer records its complete business details and at least one bank account, and confirms them, before any work.
--   * A dealer can hold several bank accounts. One is the main one; each says whether it prints on quotations and bills.
--   * The lock is here, not only on the screens: until onboarding is complete every other command of that dealer is refused.
begin;
set local lock_timeout = '5s';

alter table public.trade_legal_entities
  add column trade_name text check (length(trade_name) <= 160), add column business_type text check (business_type in ('proprietorship', 'partnership', 'llp', 'private_limited', 'public_limited', 'huf', 'trust_or_society', 'other')),
  add column pan text check (pan ~ '^[A-Z]{5}[0-9]{4}[A-Z]$'), add column udyam_no text check (udyam_no ~ '^UDYAM-[A-Z]{2}-[0-9]{2}-[0-9]{7}$'), add column contact_person text check (length(contact_person) <= 120),
  add column city text check (length(city) <= 80), add column pincode text check (pincode ~ '^[1-9][0-9]{5}$');
alter table public.trade_units add column onboarded_at timestamptz, add column onboarded_by uuid references public.app_users(id);
-- A dealer that already works is not stopped.
update public.trade_units u set onboarded_at = clock_timestamp() where exists (select 1 from public.trade_docs d where d.unit_id = u.id);

create table public.trade_bank_accounts (
  id uuid primary key default gen_random_uuid(), company_id uuid not null, unit_id uuid not null, account_name text not null check (length(btrim(account_name)) between 2 and 160), bank_name text not null check (length(btrim(bank_name)) between 2 and 120),
  branch text check (length(branch) <= 120), account_no text not null check (account_no ~ '^[0-9A-Z]{6,20}$'), ifsc text not null check (ifsc ~ '^[A-Z]{4}0[A-Z0-9]{6}$'), account_type text not null check (account_type in ('current', 'savings', 'cash_credit', 'overdraft')),
  upi_id text check (upi_id ~ '^[A-Za-z0-9._-]{2,60}@[A-Za-z][A-Za-z0-9]{1,30}$'), is_primary boolean not null default false, show_on_documents boolean not null default true, is_active boolean not null default true,
  created_by uuid not null references public.app_users(id), created_at timestamptz not null default clock_timestamp(), updated_at timestamptz not null default clock_timestamp(),
  foreign key (company_id, unit_id) references public.trade_units(company_id, id) on delete cascade, check (is_active or not is_primary));
create unique index trade_bank_one_primary on public.trade_bank_accounts(unit_id) where is_primary;
create unique index trade_bank_no_twins on public.trade_bank_accounts(unit_id, ifsc, account_no) where is_active;
alter table public.trade_bank_accounts enable row level security; revoke all on public.trade_bank_accounts from public, anon, authenticated, service_role;
create trigger zz_trade_history after insert or update or delete on public.trade_bank_accounts for each row execute function private.audit_row_change('trade');

-- ------------------------------------------------------------------ what is still missing
create function private.trade_onboarding_missing(p_unit uuid) returns text[] language sql stable security definer set search_path = public, private as $$
  select array_remove(array[
    case when e.legal_name is null then 'legal_name' end, case when e.business_type is null then 'business_type' end, case when e.gst_registered and e.gstin is null then 'gstin' end, case when e.pan is null then 'pan' end,
    case when e.contact_person is null then 'contact_person' end, case when e.phone is null then 'phone' end, case when e.email is null then 'email' end, case when e.address is null then 'address' end, case when e.city is null then 'city' end, case when e.state_code is null then 'state_code' end, case when e.pincode is null then 'pincode' end,
    case when not exists (select 1 from public.trade_bank_accounts b where b.unit_id = u.id and b.is_active and b.is_primary) then 'bank' end, case when not exists (select 1 from public.trade_sites s where s.unit_id = u.id and s.is_active) then 'site' end], null)
  from public.trade_units u left join public.trade_legal_entities e on e.id = u.legal_entity_id where u.id = p_unit $$;
create function private.trade_onboarding_gate(c private.trade_ctx, p_command text) returns void language plpgsql stable security definer set search_path = public, private as $$
begin
  if (select onboarded_at from public.trade_units where id = c.unit_id) is not null then return; end if;
  if split_part(p_command, '.', 1) in ('onboarding', 'bank', 'import') or p_command in ('entity.save', 'unit.update', 'settings.save', 'site.save') then return; end if;
  raise exception '%', case when c.super then 'Complete the business details, bank account and confirmation first. Work starts after that.' else 'The owner of this dealer has not completed the business details yet. Work starts after that.' end using errcode = '23514', hint = 'onboarding';
end $$;

-- ------------------------------------------------------------------ commands: the dealer's owner, or Omalco for it
create function private.trade_cmd_onboarding(c private.trade_ctx, p_command text, p jsonb) returns jsonb language plpgsql security definer set search_path = public, private as $$
declare u public.trade_units; e public.trade_legal_entities; b public.trade_bank_accounts; v_reg boolean; v_gst text; v_pan text; v_state text; v_phone text; v_mail text; v_pin text; v_udyam text; v_type text; v_id uuid; v_miss text[]; v_n integer; v_note text; v_theirs text;
begin
  if not c.super then raise exception 'Only the dealer''s owner records business and bank details' using errcode = '42501'; end if;
  select * into u from public.trade_units where id = c.unit_id for update; select * into e from public.trade_legal_entities where id = u.legal_entity_id for update;
  if p_command = 'onboarding.business' then
    v_reg := coalesce((p ->> 'gst_registered')::boolean, true); v_gst := case when v_reg then upper(private.trade_txt(p, 'gstin', 'GSTIN', 15, 15)) end; v_state := private.trade_txt(p, 'state_code', 'State', 2, 2); v_pan := upper(private.trade_txt(p, 'pan', 'PAN', 10, 10, not v_reg)); v_type := private.trade_txt(p, 'business_type', 'Type of business', 3, 30);
    if v_type not in ('proprietorship', 'partnership', 'llp', 'private_limited', 'public_limited', 'huf', 'trust_or_society', 'other') then raise exception 'Choose the type of business' using errcode = '22023'; end if;
    if private.ap_gst_state(v_state) is null then raise exception 'Choose the state' using errcode = '22023'; end if;
    if v_gst is not null then
      if not private.ap_gstin_valid(v_gst) then raise exception 'This GSTIN is not valid. Check every character against the GST certificate.' using errcode = '22023'; end if;
      if left(v_gst, 2) <> v_state then raise exception 'The GSTIN belongs to another state. Check the state or the GSTIN.' using errcode = '22023'; end if;
      if v_pan is not null and v_pan <> substr(v_gst, 3, 10) then raise exception 'The PAN does not match the GSTIN' using errcode = '22023'; end if;
      v_pan := substr(v_gst, 3, 10);
    end if;
    if v_pan !~ '^[A-Z]{5}[0-9]{4}[A-Z]$' then raise exception 'This PAN is not valid' using errcode = '22023'; end if;
    v_phone := regexp_replace(regexp_replace(private.trade_txt(p, 'phone', 'Phone', 10, 20), '\D', '', 'g'), '^(0|91)([0-9]{10})$', '\2'); if v_phone !~ '^[1-9][0-9]{9}$' then raise exception 'Enter a 10-digit phone number' using errcode = '22023'; end if;
    v_mail := lower(private.trade_txt(p, 'email', 'Email', 5, 160)); if v_mail !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' then raise exception 'Enter a valid email address' using errcode = '22023'; end if;
    v_pin := private.trade_txt(p, 'pincode', 'PIN code', 6, 6); if v_pin !~ '^[1-9][0-9]{5}$' then raise exception 'Enter a 6-digit PIN code' using errcode = '22023'; end if;
    v_udyam := upper(private.trade_txt(p, 'udyam_no', 'Udyam number', 19, 19, false)); if v_udyam !~ '^UDYAM-[A-Z]{2}-[0-9]{2}-[0-9]{7}$' then raise exception 'Enter the Udyam number as UDYAM-XX-00-0000000' using errcode = '22023'; end if;
    if e.id is not null and e.gstin is distinct from v_gst and exists (select 1 from public.trade_docs where unit_id = u.id and doc_type in ('invoice', 'credit_note') and posted_at is not null) then raise exception 'Invoices were already issued under the recorded GSTIN; it cannot be replaced here' using errcode = '23514'; end if;
    if e.id is null then
      insert into public.trade_legal_entities(company_id, legal_name, gst_registered, gstin, state_code, address, created_by) values (c.company_id, private.trade_txt(p, 'legal_name', 'Legal name', 2, 160), v_reg, v_gst, v_state, private.trade_txt(p, 'address', 'Address', 5, 500), c.actor_id) returning * into e; update public.trade_units set legal_entity_id = e.id where id = u.id;
    end if;
    update public.trade_legal_entities set legal_name = private.trade_txt(p, 'legal_name', 'Legal name', 2, 160), trade_name = private.trade_txt(p, 'trade_name', 'Trade name', 2, 160, false), business_type = v_type, gst_registered = v_reg, gstin = v_gst, pan = v_pan, udyam_no = v_udyam, state_code = v_state,
      contact_person = private.trade_txt(p, 'contact_person', 'Contact person', 2, 120), phone = v_phone, email = v_mail, address = private.trade_txt(p, 'address', 'Address', 5, 500), city = private.trade_txt(p, 'city', 'City', 2, 80), pincode = v_pin, terms = private.trade_txt(p, 'terms', 'Terms', 5, 3000, false), updated_at = clock_timestamp() where id = e.id;
    return jsonb_build_object('id', e.id, 'message', 'Business details saved');
  elsif p_command = 'bank.save' then
    v_id := private.trade_uid(p, 'id', 'a bank account', false);
    if v_id is not null then select * into b from public.trade_bank_accounts where unit_id = u.id and id = v_id and is_active for update; if not found then raise exception 'Choose a bank account of this dealer' using errcode = '42501'; end if; end if;
    v_note := upper(regexp_replace(private.trade_txt(p, 'account_no', 'Account number', 6, 30), '[\s-]', '', 'g')); if v_note !~ '^[0-9A-Z]{6,20}$' then raise exception 'Enter the account number as the bank prints it' using errcode = '22023'; end if;
    if p ? 'account_no_again' and v_note <> upper(regexp_replace(coalesce(p ->> 'account_no_again', ''), '[\s-]', '', 'g')) then raise exception 'The two account numbers are not the same' using errcode = '22023'; end if;
    v_theirs := upper(private.trade_txt(p, 'ifsc', 'IFSC', 11, 11)); if v_theirs !~ '^[A-Z]{4}0[A-Z0-9]{6}$' then raise exception 'This IFSC is not valid. It has 11 characters and the fifth is zero.' using errcode = '22023'; end if;
    v_type := private.trade_txt(p, 'account_type', 'Kind of account', 3, 20); if v_type not in ('current', 'savings', 'cash_credit', 'overdraft') then raise exception 'Choose the kind of account' using errcode = '22023'; end if;
    v_mail := private.trade_txt(p, 'upi_id', 'UPI ID', 4, 92, false); if v_mail !~ '^[A-Za-z0-9._-]{2,60}@[A-Za-z][A-Za-z0-9]{1,30}$' then raise exception 'Enter the UPI ID as name@bank' using errcode = '22023'; end if;
    if exists (select 1 from public.trade_bank_accounts where unit_id = u.id and is_active and ifsc = v_theirs and account_no = v_note and id is distinct from v_id) then raise exception 'This bank account is already recorded' using errcode = '23505'; end if;
    if v_id is null then
      select count(*) into v_n from public.trade_bank_accounts where unit_id = u.id and is_active; if v_n >= 20 then raise exception 'This dealer already has 20 bank accounts' using errcode = '23514'; end if;
      insert into public.trade_bank_accounts(company_id, unit_id, account_name, bank_name, branch, account_no, ifsc, account_type, upi_id, is_primary, show_on_documents, created_by)
      values (c.company_id, u.id, private.trade_txt(p, 'account_name', 'Name on the account', 2, 160), private.trade_txt(p, 'bank_name', 'Bank', 2, 120), private.trade_txt(p, 'branch', 'Branch', 2, 120, false), v_note, v_theirs, v_type, v_mail, v_n = 0, coalesce((p ->> 'show_on_documents')::boolean, true), c.actor_id) returning id into v_id;
    else
      update public.trade_bank_accounts set account_name = private.trade_txt(p, 'account_name', 'Name on the account', 2, 160), bank_name = private.trade_txt(p, 'bank_name', 'Bank', 2, 120), branch = private.trade_txt(p, 'branch', 'Branch', 2, 120, false), account_no = v_note, ifsc = v_theirs, account_type = v_type, upi_id = v_mail,
        show_on_documents = coalesce((p ->> 'show_on_documents')::boolean, show_on_documents), updated_at = clock_timestamp() where id = v_id;
    end if;
    return jsonb_build_object('id', v_id, 'message', 'Bank account saved');
  elsif p_command in ('bank.primary', 'bank.remove') then
    select * into b from public.trade_bank_accounts where unit_id = u.id and id = private.trade_uid(p, 'id', 'a bank account') and is_active for update; if not found then raise exception 'Choose a bank account of this dealer' using errcode = '42501'; end if;
    if p_command = 'bank.remove' then
      if u.onboarded_at is not null and not exists (select 1 from public.trade_bank_accounts where unit_id = u.id and is_active and id <> b.id) then raise exception 'Keep at least one bank account. Add the new one first.' using errcode = '23514'; end if;
      update public.trade_bank_accounts set is_active = false, is_primary = false, updated_at = clock_timestamp() where id = b.id;
      if b.is_primary then update public.trade_bank_accounts set is_primary = true, updated_at = clock_timestamp() where id = (select id from public.trade_bank_accounts where unit_id = u.id and is_active order by created_at, id limit 1); end if;
      return jsonb_build_object('id', b.id, 'message', 'Bank account removed');
    end if;
    update public.trade_bank_accounts set is_primary = false, updated_at = clock_timestamp() where unit_id = u.id and is_primary and id <> b.id; update public.trade_bank_accounts set is_primary = true, updated_at = clock_timestamp() where id = b.id;
    return jsonb_build_object('id', b.id, 'message', 'This is now the main account');
  elsif p_command = 'onboarding.complete' then
    if u.onboarded_at is not null then return jsonb_build_object('id', u.id, 'message', 'Onboarding is already complete'); end if;
    v_miss := private.trade_onboarding_missing(u.id); if cardinality(v_miss) > 0 then raise exception 'Something is still missing. Complete the steps marked as needed.' using errcode = '23514', hint = array_to_string(v_miss, ','); end if;
    if not coalesce((p ->> 'confirmed')::boolean, false) then raise exception 'Confirm that the details are correct' using errcode = '22023'; end if;
    update public.trade_units set onboarded_at = clock_timestamp(), onboarded_by = c.actor_id, updated_at = clock_timestamp() where id = u.id;
    -- Omalco's own dealer record: only what was empty is filled.
    update public.dealers d set gst_number = coalesce(nullif(btrim(d.gst_number), ''), e.gstin), billing_address = coalesce(nullif(btrim(d.billing_address), ''), e.address), city = coalesce(nullif(btrim(d.city), ''), e.city), state = coalesce(nullif(btrim(d.state), ''), private.ap_gst_state(e.state_code)), pincode = coalesce(nullif(btrim(d.pincode), ''), e.pincode),
      phone = coalesce(nullif(btrim(d.phone), ''), e.phone), email = coalesce(nullif(btrim(d.email), ''), e.email), contact_person = coalesce(nullif(btrim(d.contact_person), ''), e.contact_person), updated_at = clock_timestamp() where d.id = u.dealer_id;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json) values (c.company_id, c.actor_id, 'trade_dealer.onboarded', 'dealers', u.dealer_id, jsonb_build_object('unit', u.id));
    select k.gst_number into v_theirs from public.customers k where k.company_id = c.company_id and k.id::text = u.settings ->> 'omalco_customer_id';
    v_note := case when u.settings ->> 'omalco_customer_id' is null then ' Link its Omalco customer record.' when nullif(btrim(v_theirs), '') is distinct from e.gstin then ' The GSTIN on its Omalco customer record is different or missing; correct it before the next invoice.' else '' end;
    perform private.ap3_notify_roles(c.company_id, array['owner', 'admin'], 'dealer_onboarded', case when v_note = '' then 'info' else 'warning' end, u.name || ' has completed its onboarding', 'It can start working now.' || v_note, 'dealer', u.dealer_id, '/dealers/' || u.id, 'dealer_onboarded:' || u.id, c.actor_id);
    return jsonb_build_object('id', u.id, 'message', 'Onboarding is complete. You can start working.');
  end if;
  raise exception 'Unknown command' using errcode = '22023';
end $$;

-- ------------------------------------------------------------------ reads and printing
create function private.trade_bank_text(p_unit uuid) returns text language sql stable security definer set search_path = public, private as $$
  select string_agg(concat_ws(', ', b.bank_name, b.branch, 'A/c name ' || b.account_name, 'A/c no. ' || b.account_no, 'IFSC ' || b.ifsc, 'UPI ' || b.upi_id), E'\n' order by b.is_primary desc, b.created_at, b.id) from public.trade_bank_accounts b where b.unit_id = p_unit and b.is_active and b.show_on_documents $$;
create or replace function private.trade_entity_json(p_unit uuid) returns jsonb language sql stable security definer set search_path = public, private as $$
  select to_jsonb(e) - array['company_id', 'created_by', 'created_at', 'updated_at', 'pan', 'udyam_no'] || jsonb_build_object('bank_details', coalesce(private.trade_bank_text(p_unit), e.bank_details)) from public.trade_legal_entities e join public.trade_units u on u.legal_entity_id = e.id where u.id = p_unit $$;
create function private.trade_onboarding_read(c private.trade_ctx) returns jsonb language plpgsql stable security definer set search_path = public, private as $$
begin
  if not c.super then return (select jsonb_build_object('allowed', false, 'onboarded_at', onboarded_at) from public.trade_units where id = c.unit_id); end if;
  return (select jsonb_build_object('allowed', true, 'onboarded_at', u.onboarded_at, 'missing', to_jsonb(private.trade_onboarding_missing(u.id)), 'business', (select to_jsonb(e) - array['company_id', 'created_by', 'created_at', 'updated_at', 'bank_details'] from public.trade_legal_entities e where e.id = u.legal_entity_id),
    'accounts', (select coalesce(jsonb_agg(jsonb_build_object('id', b.id, 'account_name', b.account_name, 'bank_name', b.bank_name, 'branch', b.branch, 'account_no', b.account_no, 'ifsc', b.ifsc, 'account_type', b.account_type, 'upi_id', b.upi_id, 'is_primary', b.is_primary, 'show_on_documents', b.show_on_documents) order by b.is_primary desc, b.created_at, b.id), '[]'::jsonb) from public.trade_bank_accounts b where b.unit_id = u.id and b.is_active))
    from public.trade_units u where u.id = c.unit_id);
end $$;

-- The earlier dealer order and quotation screens follow the same rule.
create function private.trade_guard_onboarding() returns trigger language plpgsql security definer set search_path = public, private as $$
declare v_dealer uuid := private.get_current_user_dealer_id();
begin
  if v_dealer is not null and exists (select 1 from public.trade_units where dealer_id = v_dealer and onboarded_at is null) then raise exception 'Complete your business details and bank account first. Work starts after that.' using errcode = '23514', hint = 'onboarding'; end if;
  return new;
end $$;
create trigger a_trade_guard_onboarding before insert on public.dealer_orders for each row execute function private.trade_guard_onboarding();
create trigger a_trade_guard_onboarding before insert on public.quotes for each row execute function private.trade_guard_onboarding();

-- Each gateway is changed at one exact place; one that reads differently stops the migration.
do $$ declare x text[]; v_def text; v_hits integer; begin
  foreach x slice 1 in array array[
    ['public.trade_command', E'  v_req := private.trade_uid(p, ''request_id'', ''the request key'');', E'  if p_command not like ''dealer.%'' then perform private.trade_onboarding_gate(c, p_command); end if;\n  v_req := private.trade_uid(p, ''request_id'', ''the request key'');'],
    ['public.trade_command', E'    when split_part(p_command, ''.'', 1) = ''import'' then', E'    when split_part(p_command, ''.'', 1) in (''onboarding'', ''bank'') then private.trade_cmd_onboarding(c, p_command, p)\n    when split_part(p_command, ''.'', 1) = ''import'' then'],
    ['public.trade_read', E'  case p_view\n  when ''context'' then', E'  if p_view = ''onboarding'' then return private.trade_onboarding_read(c); end if;\n  case p_view\n  when ''context'' then'],
    ['public.trade_read', '''valuation_method'', u.valuation_method, ''settings'', u.settings)', '''valuation_method'', u.valuation_method, ''settings'', u.settings, ''onboarded'', u.onboarded_at is not null)'],
    ['private.trade_dealers', 'u.legal_entity_id is not null legal_ready,', 'u.legal_entity_id is not null legal_ready, u.onboarded_at,']] loop
    select replace(pg_get_functiondef(p.oid), chr(13), '') into strict v_def from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname || '.' || p.proname = x[1]; v_hits := (length(v_def) - length(replace(v_def, x[2], ''))) / length(x[2]);
    if v_hits <> 1 then raise exception 'The gateway % is not the expected one (%)', x[1], v_hits; end if; execute replace(v_def, x[2], x[3]); end loop;
end $$;

do $$ declare f record; r record; begin
  for f in select p.oid::regprocedure sig from pg_proc p where p.pronamespace = 'private'::regnamespace and p.proname like 'trade\_%' loop execute format('revoke all on function %s from public, anon, authenticated, service_role', f.sig); end loop;
  for r in select * from private.p16_unindexed_business_fks() where table_name in ('trade_bank_accounts', 'trade_units') order by 1, 2 loop
    execute format('create index if not exists %I on public.%I (%s)', left(r.table_name, 44) || '_p16fk_' || left(md5(r.constraint_name), 8), r.table_name, (select string_agg(quote_ident(col), ', ') from unnest(r.columns) col)); end loop; end $$;
commit;
