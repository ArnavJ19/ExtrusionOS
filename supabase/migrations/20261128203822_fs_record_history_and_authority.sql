begin;
set local lock_timeout = '5s';

create table if not exists public.authority_rules (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  transaction_type text not null check (transaction_type in ('quote', 'low_margin_quote', 'expense', 'discount', 'credit_limit_override', 'stock_adjustment',
    'write_off', 'purchase_order', 'payment', 'concession', 'price_override')),
  min_amount numeric(16, 2) not null default 0 check (min_amount >= 0),
  max_amount numeric(16, 2) check (max_amount is null or max_amount > min_amount),
  approver_roles text[] not null check (cardinality(approver_roles) between 1 and 6),
  second_approver_from numeric(16, 2) check (second_approver_from is null or second_approver_from >= 0),
  second_approver_roles text[] check (second_approver_roles is null or cardinality(second_approver_roles) between 1 and 6),
  reason text not null check (length(reason) between 5 and 300),
  created_by uuid not null references public.app_users(id),
  created_by_name text not null,
  created_at timestamptz not null default now(),
  retired_at timestamptz,
  retired_by uuid references public.app_users(id),
  retired_reason text
);
create index if not exists authority_rules_active_idx on public.authority_rules(company_id, transaction_type, min_amount) where retired_at is null;
alter table public.authority_rules enable row level security;
revoke all on public.authority_rules from public, anon, authenticated;

create table if not exists public.authority_delegations (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  from_user uuid not null references public.app_users(id),
  to_user uuid not null references public.app_users(id),
  transaction_types text[],
  starts_on date not null,
  ends_on date not null,
  reason text not null check (length(reason) between 5 and 300),
  created_by uuid not null references public.app_users(id),
  created_at timestamptz not null default now(),
  revoked_at timestamptz,
  revoked_by uuid references public.app_users(id),
  check (from_user <> to_user),
  check (ends_on >= starts_on and ends_on - starts_on <= 90)
);
create index if not exists authority_delegations_idx on public.authority_delegations(company_id, to_user, starts_on, ends_on) where revoked_at is null;
alter table public.authority_delegations enable row level security;
revoke all on public.authority_delegations from public, anon, authenticated;

create table if not exists public.authority_approvals (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  transaction_type text not null,
  source_type text not null,
  source_id uuid not null,
  source_version text,
  amount numeric(16, 2),
  rule_id uuid references public.authority_rules(id),
  step integer not null check (step in (1, 2)),
  completes boolean not null,
  approver_id uuid not null references public.app_users(id) on delete restrict,
  approver_name text,
  approver_role text,
  via_delegation uuid references public.authority_delegations(id),
  requester_id uuid references public.app_users(id) on delete restrict,
  approved_at timestamptz not null default now()
);
create index if not exists authority_approvals_idx on public.authority_approvals(company_id, approved_at desc);
create index if not exists authority_approvals_source_idx on public.authority_approvals(company_id, source_type, source_id, source_version);
alter table public.authority_approvals enable row level security;
revoke all on public.authority_approvals from public, anon, authenticated;
drop trigger if exists authority_approvals_immutable on public.authority_approvals;
create trigger authority_approvals_immutable before update or delete on public.authority_approvals for each row execute function private.fs_immutable_ledger();

create or replace function private.authority_check_step(p_company uuid, p_type text, p_amount numeric, p_actor uuid, p_requester uuid, p_step integer)
returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare r public.authority_rules%rowtype; v_role text; v_delegation uuid; v_today date := private.business_today(); v_roles text[]; v_requires boolean;
begin
  if not exists (select 1 from public.authority_rules where company_id = p_company and transaction_type = p_type and retired_at is null) then
    return jsonb_build_object('configured', false);
  end if;
  select * into r from public.authority_rules
  where company_id = p_company and transaction_type = p_type and retired_at is null
    and coalesce(p_amount, 0) >= min_amount and (max_amount is null or coalesce(p_amount, 0) < max_amount)
  order by min_amount desc limit 1;
  if r.id is null then
    return jsonb_build_object('configured', true, 'allowed', false, 'reason', 'No approval band covers INR ' || to_char(coalesce(p_amount, 0), 'FM999999999990.00') || ' for this transaction type.');
  end if;
  v_requires := r.second_approver_from is not null and coalesce(p_amount, 0) >= r.second_approver_from;
  v_roles := case when p_step = 2 then coalesce(r.second_approver_roles, r.approver_roles) else r.approver_roles end;
  if p_requester is not null and p_requester = p_actor then
    return jsonb_build_object('configured', true, 'allowed', false, 'rule_id', r.id, 'requires_second', v_requires, 'reason', 'Nobody approves their own entry.');
  end if;
  select role into v_role from public.app_users where id = p_actor and company_id = p_company and is_active;
  if v_role is null then return jsonb_build_object('configured',true,'allowed',false,'rule_id',r.id,
    'reason','Only active staff in this company may approve.','requires_second',v_requires); end if;
  if v_role = any(v_roles) then
    return jsonb_build_object('configured', true, 'allowed', true, 'rule_id', r.id, 'role', v_role, 'step', p_step,
      'requires_second', v_requires, 'second_roles', to_jsonb(coalesce(r.second_approver_roles, r.approver_roles)));
  end if;
  -- Standing in for someone on leave: the delegator's role counts, for the dates and types delegated.
  select d.id, u.role into v_delegation, v_role from public.authority_delegations d join public.app_users u on u.id = d.from_user and u.company_id = p_company and u.is_active
  where d.company_id = p_company and d.to_user = p_actor and d.revoked_at is null and v_today between d.starts_on and d.ends_on
    and (d.transaction_types is null or p_type = any(d.transaction_types)) and u.role = any(v_roles) and d.from_user is distinct from p_requester
  order by d.created_at limit 1;
  if v_delegation is not null then
    return jsonb_build_object('configured', true, 'allowed', true, 'rule_id', r.id, 'role', v_role, 'via_delegation', v_delegation, 'step', p_step,
      'requires_second', v_requires, 'second_roles', to_jsonb(coalesce(r.second_approver_roles, r.approver_roles)));
  end if;
  return jsonb_build_object('configured', true, 'allowed', false, 'rule_id', r.id, 'requires_second', v_requires,
    'reason', case when p_step = 2 then 'The second approval must come from: ' || array_to_string(v_roles, ', ') || '.'
      else 'Your role does not approve this amount: ' || array_to_string(v_roles, ', ') || ' do.' end);
end;
$$;
revoke all on function private.authority_check_step(uuid, text, numeric, uuid, uuid, integer) from public, anon, authenticated;

-- Kept for any caller of the original signature: the first (or only) approval.
create or replace function private.authority_check(p_company uuid, p_type text, p_amount numeric, p_actor uuid, p_requester uuid)
returns jsonb language sql stable security definer set search_path = public, private as $$
  select private.authority_check_step(p_company, p_type, p_amount, p_actor, p_requester, 1);
$$;
revoke all on function private.authority_check(uuid, text, numeric, uuid, uuid) from public, anon, authenticated;

-- The approval inbox lists a request for anyone who may give either step. Which step is due is checked when the
-- decision is applied (private.authority_enforce), where the pending first approval is known.
create or replace function private.approval_role_allowed(p_role text, p_type text, p_low_margin boolean, p_amount numeric)
returns boolean language plpgsql stable security definer set search_path = public, private as $$
declare v jsonb; v_type text := case when p_type = 'quote' and coalesce(p_low_margin, false) then 'low_margin_quote' else p_type end; v_company uuid := private.get_current_user_company_id();
begin
  v := private.authority_check_step(v_company, v_type, p_amount, auth.uid(), null, 1);
  if coalesce((v ->> 'configured')::boolean, false) then
    if coalesce((v ->> 'allowed')::boolean, false) then return true; end if;
    if not coalesce((v ->> 'requires_second')::boolean, false) then return false; end if;
    return coalesce((private.authority_check_step(v_company, v_type, p_amount, auth.uid(), null, 2) ->> 'allowed')::boolean, false);
  end if;
  return case p_type
    when 'quote' then p_role in ('owner','admin') or (p_role = 'sales_manager' and not coalesce(p_low_margin, false))
    when 'expense' then p_role in ('owner','admin') or (p_role = 'accounts' and coalesce(p_amount, 0) <= private.expense_approval_threshold())
    else false end;
end;
$$;
revoke all on function private.approval_role_allowed(text, text, boolean, numeric) from public, anon, authenticated;

-- Enforcement at the record. When a first approval is already held on this version and the rule needs a second
-- approver, the actor is checked against the second-approver roles; otherwise against the first-approver roles.
create or replace function private.authority_enforce(p_company uuid, p_type text, p_source_type text, p_source uuid, p_version text, p_hold_version text, p_amount numeric, p_requester uuid)
returns boolean language plpgsql security definer set search_path = public, private as $$
declare v jsonb; v_actor uuid := auth.uid(); v_first public.authority_approvals%rowtype; v_name text; v_role text;
begin
  if v_actor is null then return true; end if;
  perform pg_advisory_xact_lock_shared(hashtextextended(p_company::text || ':approval-authority', 0));
  v := private.authority_check_step(p_company, p_type, p_amount, v_actor, p_requester, 1);
  if not coalesce((v ->> 'configured')::boolean, false) then return true; end if;
  select * into v_first from public.authority_approvals where company_id = p_company and source_type = p_source_type and source_id = p_source
    and source_version = p_version and rule_id = (v->>'rule_id')::uuid and transaction_type = p_type and step = 1 and not completes order by approved_at desc limit 1;
  if v_first.id is not null and coalesce((v ->> 'requires_second')::boolean, false) then
    if v_first.approver_id = v_actor then raise exception 'AP: A second, different person must approve this amount.' using errcode = '42501'; end if;
    v := private.authority_check_step(p_company, p_type, p_amount, v_actor, p_requester, 2);
  end if;
  if not coalesce((v ->> 'allowed')::boolean, false) then raise exception 'AP: %', v ->> 'reason' using errcode = '42501'; end if;
  select coalesce(nullif(btrim(full_name), ''), email), role into v_name, v_role from public.app_users where id = v_actor;
  if not coalesce((v ->> 'requires_second')::boolean, false) then
    insert into public.authority_approvals(company_id, transaction_type, source_type, source_id, source_version, amount, rule_id, step, completes, approver_id, approver_name, approver_role, via_delegation, requester_id)
    values (p_company, p_type, p_source_type, p_source, p_version, p_amount, (v ->> 'rule_id')::uuid, 1, true, v_actor, v_name, v_role, (v ->> 'via_delegation')::uuid, p_requester);
    return true;
  end if;
  if v_first.id is null then
    insert into public.authority_approvals(company_id, transaction_type, source_type, source_id, source_version, amount, rule_id, step, completes, approver_id, approver_name, approver_role, via_delegation, requester_id)
    values (p_company, p_type, p_source_type, p_source, p_hold_version, p_amount, (v ->> 'rule_id')::uuid, 1, false, v_actor, v_name, v_role, (v ->> 'via_delegation')::uuid, p_requester);
    return false;
  end if;
  insert into public.authority_approvals(company_id, transaction_type, source_type, source_id, source_version, amount, rule_id, step, completes, approver_id, approver_name, approver_role, via_delegation, requester_id)
  values (p_company, p_type, p_source_type, p_source, p_version, p_amount, (v ->> 'rule_id')::uuid, 2, true, v_actor, v_name, v_role, (v ->> 'via_delegation')::uuid, p_requester);
  return true;
end;
$$;
revoke all on function private.authority_enforce(uuid, text, text, uuid, text, text, numeric, uuid) from public, anon, authenticated;

-- JSON array or nothing: null, a missing key or a scalar all read as an empty list.
create or replace function private.ap_json_list(p_value jsonb)
returns text[] language sql immutable set search_path = public, private as $$
  select case when jsonb_typeof(p_value) = 'array' then (select array_agg(distinct x) from jsonb_array_elements_text(p_value) x) end;
$$;
revoke all on function private.ap_json_list(jsonb) from public, anon, authenticated;

create or replace function public.fs_authority(p_command text, p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare
  c record; v_type text; v_min numeric; v_max numeric; v_roles text[]; v_second numeric; v_second_roles text[]; v_reason text; v_id uuid;
  v_from uuid; v_to uuid; v_start date; v_end date; v_types text[]; v_month date; v_valid text[];
  v_allowed constant text[] := array['owner','admin','sales_manager','accounts','factory_manager','production_manager','inventory_manager','dispatch_manager','quality'];
  -- Types whose approvals are decided in the approval inbox today, and the roles that can open it (approval_inbox_command).
  v_enforced constant text[] := array['quote','low_margin_quote','expense','purchase_order','credit_limit_override'];
  v_inbox constant text[] := array['owner','admin','sales_manager','accounts'];
begin
  if p_command = 'overview' then
    select * into c from private.ap_ctx(array['owner', 'admin']);
    return jsonb_build_object(
      'rules', coalesce((select jsonb_agg(to_jsonb(r) - 'company_id' order by r.transaction_type, r.min_amount) from public.authority_rules r where r.company_id = c.company_id and r.retired_at is null), '[]'::jsonb),
      'retired', coalesce((select jsonb_agg(to_jsonb(r) - 'company_id' order by r.retired_at desc) from (select * from public.authority_rules where company_id = c.company_id and retired_at is not null order by retired_at desc limit 10) r), '[]'::jsonb),
      'delegations', coalesce((select jsonb_agg(jsonb_build_object('id', d.id, 'from', fu.full_name, 'to', tu.full_name, 'types', d.transaction_types, 'starts_on', d.starts_on,
          'ends_on', d.ends_on, 'reason', d.reason, 'revoked_at', d.revoked_at, 'active', d.revoked_at is null and private.business_today() between d.starts_on and d.ends_on) order by d.starts_on desc)
        from public.authority_delegations d left join public.app_users fu on fu.id = d.from_user left join public.app_users tu on tu.id = d.to_user
        where d.company_id = c.company_id and (d.revoked_at is null and d.ends_on >= private.business_today() - 30)), '[]'::jsonb),
      'people', coalesce((select jsonb_agg(jsonb_build_object('id', u.id, 'name', coalesce(u.full_name, u.email), 'role', u.role) order by u.full_name)
        from public.app_users u where u.company_id = c.company_id and u.is_active and u.dealer_id is null and u.role = any(v_allowed)), '[]'::jsonb),
      'can_edit_rules', c.role = 'owner',
      'enforced_types', to_jsonb(v_enforced),
      'inbox_roles', to_jsonb(v_inbox));

  elsif p_command = 'save_rule' then
    select * into c from private.ap_ctx(array['owner']);
    perform pg_advisory_xact_lock(hashtextextended(c.company_id::text || ':approval-authority', 0));
    v_type := p_payload ->> 'transaction_type';
    if v_type is null or not (v_type = any(v_enforced)) then
      raise exception 'AP: Choose a transaction type connected to approval authority.';
    end if;
    begin
      v_min := coalesce(nullif(p_payload ->> 'min_amount', '')::numeric, 0);
      v_max := nullif(p_payload ->> 'max_amount', '')::numeric;
      v_second := nullif(p_payload ->> 'second_approver_from', '')::numeric;
    exception when others then raise exception 'AP: Enter amounts as numbers.';
    end;
    if v_min < 0 or (v_max is not null and v_max <= v_min) then raise exception 'AP: The band must start at 0 or more and end above where it starts.'; end if;
    if v_second is not null and (v_second < v_min or (v_max is not null and v_second >= v_max)) then raise exception 'AP: The second-approver amount must fall inside the band.'; end if;
    v_roles := private.ap_json_list(p_payload -> 'approver_roles');
    v_second_roles := private.ap_json_list(p_payload -> 'second_approver_roles');
    if v_roles is null then raise exception 'AP: Choose at least one approving role.'; end if;
    v_valid := case when v_type in ('purchase_order','credit_limit_override') then array['owner','admin','accounts'] else v_inbox end;
    if not (v_roles <@ v_valid) or (v_second_roles is not null and not (v_second_roles <@ v_valid)) then
      if v_type = any(v_enforced) then
        raise exception 'AP: Quotation and expense approvals are decided in the approval inbox, so choose from owner, admin, sales_manager and accounts.';
      end if;
      raise exception 'AP: Choose valid approving roles.';
    end if;
    v_reason := private.ap_text(p_payload ->> 'reason', 'Reason', 5, 300);
    v_id := private.ap_uuid(p_payload, 'replaces', false);
    if v_id is not null then
      update public.authority_rules set retired_at = now(), retired_by = c.actor_id, retired_reason = 'Replaced: ' || v_reason
      where id = v_id and company_id = c.company_id and retired_at is null;
      if not found then raise exception 'AP: The rule being replaced was already changed. Reload.'; end if;
    end if;
    if exists (select 1 from public.authority_rules where company_id = c.company_id and transaction_type = v_type and retired_at is null
      and numrange(min_amount, max_amount, '[)') && numrange(v_min, v_max, '[)')) then
      raise exception 'AP: This band overlaps an active band for the same transaction type. Replace or retire that rule first.';
    end if;
    insert into public.authority_rules(company_id, transaction_type, min_amount, max_amount, approver_roles, second_approver_from, second_approver_roles, reason, created_by, created_by_name)
    values (c.company_id, v_type, v_min, v_max, v_roles, v_second, v_second_roles, v_reason, c.actor_id, c.full_name) returning id into v_id;
    return jsonb_build_object('id', v_id);

  elsif p_command = 'retire_rule' then
    select * into c from private.ap_ctx(array['owner']);
    perform pg_advisory_xact_lock(hashtextextended(c.company_id::text || ':approval-authority', 0));
    v_id := private.ap_uuid(p_payload, 'id');
    v_reason := private.ap_text(p_payload ->> 'reason', 'Reason', 5, 300);
    update public.authority_rules set retired_at = now(), retired_by = c.actor_id, retired_reason = v_reason where id = v_id and company_id = c.company_id and retired_at is null;
    if not found then raise exception 'AP: This rule was already retired. Reload.'; end if;
    return jsonb_build_object('retired', true);

  elsif p_command = 'delegate' then
    select * into c from private.ap_ctx(array['owner', 'admin']);
    v_from := private.ap_uuid(p_payload, 'from_user'); v_to := private.ap_uuid(p_payload, 'to_user');
    if v_from = v_to then raise exception 'AP: Choose two different people.'; end if;
    if (select count(*) from public.app_users where id in (v_from, v_to) and company_id = c.company_id and is_active and dealer_id is null) <> 2 then raise exception 'Not permitted' using errcode = '42501'; end if;
    if c.role = 'admin' and exists (select 1 from public.app_users where id = v_from and role = 'owner') then raise exception 'AP: Only the owner can delegate the owner''s authority.' using errcode = '42501'; end if;
    begin v_start := (p_payload ->> 'starts_on')::date; v_end := (p_payload ->> 'ends_on')::date; exception when others then raise exception 'AP: Use dates as YYYY-MM-DD.'; end;
    if v_start is null or v_end is null or v_end < v_start or v_end - v_start > 90 or v_end < private.business_today() then raise exception 'AP: Choose a leave period of up to 90 days that has not ended.'; end if;
    v_types := private.ap_json_list(p_payload -> 'transaction_types');
    if (v_types is null or v_types && v_enforced)
      and not exists (select 1 from public.app_users where id = v_to and company_id = c.company_id and role = any(v_inbox)) then
      raise exception 'AP: Quotation and expense approvals are decided in the approval inbox, which this person''s role cannot open. Delegate only other transaction types, or choose an owner, admin, sales manager or accounts user.';
    end if;
    v_reason := private.ap_text(p_payload ->> 'reason', 'Reason', 5, 300);
    insert into public.authority_delegations(company_id, from_user, to_user, transaction_types, starts_on, ends_on, reason, created_by)
    values (c.company_id, v_from, v_to, v_types, v_start, v_end, v_reason, c.actor_id) returning id into v_id;
    return jsonb_build_object('id', v_id);

  elsif p_command = 'revoke_delegation' then
    select * into c from private.ap_ctx(array['owner', 'admin']);
    v_id := private.ap_uuid(p_payload, 'id');
    update public.authority_delegations set revoked_at = now(), revoked_by = c.actor_id where id = v_id and company_id = c.company_id and revoked_at is null;
    if not found then raise exception 'AP: This delegation was already ended. Reload.'; end if;
    return jsonb_build_object('revoked', true);

  elsif p_command = 'report' then
    select * into c from private.ap_ctx(array['owner', 'admin']);
    begin v_month := date_trunc('month', coalesce(nullif(p_payload ->> 'month', '')::date, private.business_today()))::date; exception when others then raise exception 'AP: Use a month as YYYY-MM-01.'; end;
    return jsonb_build_object('month', v_month,
      'approvals', coalesce((select jsonb_agg(jsonb_build_object('at', a.approved_at, 'type', a.transaction_type, 'source_type', a.source_type, 'source_id', a.source_id,
          'reference', coalesce(q.quote_number, e.expense_number, p.po_number, o.order_number), 'amount', a.amount, 'step', a.step, 'completes', a.completes, 'approver', a.approver_name, 'role', a.approver_role,
          'delegated', a.via_delegation is not null, 'requester', ru.full_name) order by a.approved_at desc)
        from public.authority_approvals a
        left join public.quotes q on a.source_type = 'quote' and q.id = a.source_id
        left join public.expense_ledger e on a.source_type = 'expense' and e.id = a.source_id
        left join public.purchase_orders p on a.source_type = 'purchase_order' and p.id = a.source_id and p.company_id=a.company_id
        left join public.orders o on a.source_type = 'order' and o.id = a.source_id and o.company_id=a.company_id
        left join public.app_users ru on ru.id = a.requester_id
        where a.company_id = c.company_id and (a.approved_at at time zone 'Asia/Kolkata')::date >= v_month and (a.approved_at at time zone 'Asia/Kolkata')::date < (v_month + interval '1 month')::date), '[]'::jsonb),
      'delegated_count', (select count(*) from public.authority_approvals a where a.company_id = c.company_id and a.via_delegation is not null
        and (a.approved_at at time zone 'Asia/Kolkata')::date >= v_month and (a.approved_at at time zone 'Asia/Kolkata')::date < (v_month + interval '1 month')::date));

  elsif p_command = 'awaiting' then
    select * into c from private.ap_ctx(array['owner', 'admin', 'sales_manager', 'accounts']);
    return coalesce((select jsonb_agg(jsonb_build_object('source_type', a.source_type, 'source_id', a.source_id, 'first_approver', a.approver_name, 'at', a.approved_at))
      from public.authority_approvals a
      where a.company_id = c.company_id and a.step = 1 and not a.completes
        and (c.role in ('owner','admin') or (c.role = 'sales_manager' and a.source_type = 'quote') or (c.role = 'accounts' and a.source_type = 'expense'))
        and not exists (select 1 from public.authority_approvals b where b.company_id = a.company_id and b.source_id = a.source_id and b.source_version = a.source_version and b.step = 2)
        and ((a.source_type = 'quote' and exists (select 1 from public.quotes q where q.id = a.source_id and q.status = 'internal_review' and private.approval_quote_version(q) = a.source_version))
          or (a.source_type = 'expense' and exists (select 1 from public.expense_ledger e where e.id = a.source_id and e.approval_status = 'pending_approval' and private.approval_expense_version(e) = a.source_version)))), '[]'::jsonb);
  end if;
  raise exception 'AP: Unknown authority request.';
end;
$$;
revoke all on function public.fs_authority(text, jsonb) from public, anon;
grant execute on function public.fs_authority(text, jsonb) to authenticated;

create or replace function private.authority_quote_guard()
returns trigger language plpgsql security definer set search_path = public, private as $$
declare
  v_hold public.quotes%rowtype;
  v_type text := case when old.low_margin_approval_required then 'low_margin_quote' else 'quote' end;
begin
  if old.status = 'internal_review' and new.status = 'approved_for_sending' then
    if row(old.grand_total,old.total_margin_amount,old.low_margin_approval_required)
      is distinct from row(new.grand_total,new.total_margin_amount,new.low_margin_approval_required)
      and exists(select 1 from public.authority_rules r where r.company_id=old.company_id and r.retired_at is null
        and r.transaction_type in ('quote','low_margin_quote'))
    then raise exception 'AP: Quote costing changed. Save the current costing and review the updated quotation.' using errcode='42501'; end if;
    v_hold := old; v_hold.updated_at := clock_timestamp();
    if not private.authority_enforce(new.company_id, v_type, 'quote', old.id,
        private.approval_quote_version(old), private.approval_quote_version(v_hold), old.grand_total, old.created_by) then
      return v_hold; -- first of two approvals: the quotation stays in review, otherwise unchanged
    end if;
  end if;
  return new;
end;
$$;
revoke all on function private.authority_quote_guard() from public, anon, authenticated;
-- Named to run after the other before-update triggers, so "unchanged" includes updated_at.
drop trigger if exists zz_fs_authority_quote on public.quotes;
create trigger zz_fs_authority_quote before update of status on public.quotes for each row execute function private.authority_quote_guard();

create or replace function private.authority_expense_guard()
returns trigger language plpgsql security definer set search_path = public, private as $$
declare v_hold public.expense_ledger%rowtype;
begin
  if old.approval_status = 'pending_approval' and new.approval_status = 'approved' then
    v_hold := old; v_hold.updated_at := clock_timestamp();
    if not private.authority_enforce(new.company_id, 'expense', 'expense', old.id, private.approval_expense_version(old), private.approval_expense_version(v_hold), old.total_amount, old.created_by) then
      return v_hold;
    end if;
  end if;
  return new;
end;
$$;
revoke all on function private.authority_expense_guard() from public, anon, authenticated;
drop trigger if exists zz_fs_authority_expense on public.expense_ledger;
create trigger zz_fs_authority_expense before update of approval_status on public.expense_ledger for each row execute function private.authority_expense_guard();

create table public.record_history_events (
  id uuid primary key references public.audit_logs_enterprise(id) on delete restrict,
  company_id uuid not null references public.companies(id) on delete restrict,
  entity_type text not null,
  entity_id uuid not null,
  action_type text not null,
  occurred_at timestamptz not null,
  actor_staff_id uuid,
  actor_name text,
  actor_role text,
  foreign key (company_id,actor_staff_id) references public.app_users(company_id,id) on delete restrict
);
create index record_history_entity_idx on public.record_history_events(company_id, entity_type, entity_id, occurred_at desc, id desc);
create index record_history_staff_idx on public.record_history_events(company_id,actor_staff_id)
  where actor_staff_id is not null;

create table public.record_history_fields (
  event_id uuid not null references public.record_history_events(id) on delete restrict,
  field text not null,
  old_value jsonb,
  new_value jsonb,
  confidential boolean not null,
  primary key (event_id, field)
);

create function private.history_source(p_type text)
returns text language sql immutable set search_path = ''
as $$
  select coalesce(
    case p_type
      when 'order' then 'orders' when 'quote' then 'quotes' when 'invoice' then 'invoices'
      when 'dispatch' then 'dispatches' when 'payment' then 'payments' when 'production_job' then 'production_jobs'
      when 'expense' then 'expense_ledger' when 'app_user' then 'app_users'
      when 'purchase_order' then 'purchase_orders'
      when 'inventory_item' then 'inventory_items' when 'die' then 'dies'
      when 'customer' then 'customers' when 'profile' then 'aluminium_profiles'
      when 'shipment' then 'shipments' when 'dealer_order' then 'dealer_orders'
    end,
    case when p_type in ('orders','quotes','invoices','dispatches','payments','production_jobs','expense_ledger',
      'app_users','inventory_items','dies','customers','aluminium_profiles','shipments','dealer_orders','vendors',
      'machines','foundry_batches','foundry_billets','outsourced_billet_batches','foundry_aluminium_scrap',
      'foundry_external_aluminium_sources','finishing_jobs','quality_inspections','packaging_jobs','purchase_orders',
      'expense_payments','breakdown_logs','maintenance_schedules','energy_readings','stock_transfers',
      'profile_stock_batches','tasks','technical_drawings') then p_type end
  );
$$;
revoke all on function private.history_source(text) from public, anon, authenticated;
grant execute on function private.history_source(text) to authenticated;

create function private.history_source_visible(p_type text, p_company uuid, p_id uuid)
returns boolean language plpgsql stable security invoker set search_path = ''
as $$
declare
  source_table text := private.history_source(p_type);
  visible boolean;
begin
  if source_table is null or not has_column_privilege(format('public.%I',source_table), 'id', 'SELECT')
    or not has_column_privilege(format('public.%I',source_table), 'company_id', 'SELECT')
  then return false; end if;
  if source_table = 'app_users' and private.get_current_user_role() not in ('owner','admin') then return false; end if;
  execute format('select exists (select 1 from public.%I where id=$1 and company_id=$2)',source_table)
    into visible using p_id,p_company;
  return visible;
exception when insufficient_privilege then
  return false;
end;
$$;
revoke all on function private.history_source_visible(text,uuid,uuid) from public, anon, authenticated;
grant execute on function private.history_source_visible(text,uuid,uuid) to authenticated;

alter table public.record_history_events enable row level security;
alter table public.record_history_fields enable row level security;
revoke all on public.record_history_events, public.record_history_fields from public, anon, authenticated;
grant select on public.record_history_events, public.record_history_fields to authenticated;
create trigger fs_record_history_events_immutable before update or delete on public.record_history_events
  for each row execute function private.fs_immutable_ledger();
create trigger fs_record_history_fields_immutable before update or delete on public.record_history_fields
  for each row execute function private.fs_immutable_ledger();
create policy record_history_events_read on public.record_history_events for select to authenticated
using (company_id = (select private.get_current_user_company_id())
  and (select private.get_current_user_dealer_id()) is null
  and private.history_source_visible(entity_type, company_id, entity_id));
create policy record_history_fields_read on public.record_history_fields for select to authenticated
using (exists (select 1 from public.record_history_events e where e.id = event_id)
  and (not confidential or (select private.get_current_user_role()) in ('owner','admin','accounts')));

create function private.project_record_history(a public.audit_logs_enterprise)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  source_table text := private.history_source(a.entity_type);
  before_row jsonb := case when jsonb_typeof(a.previous_value) = 'object' then a.previous_value else '{}' end;
  after_row jsonb := case when jsonb_typeof(a.new_value) = 'object' then a.new_value else '{}' end;
begin
  if source_table is null or a.entity_id is null then return; end if;
  insert into public.record_history_events(id,company_id,entity_type,entity_id,action_type,occurred_at,actor_staff_id,actor_name,actor_role)
    values(a.id,a.company_id,source_table,a.entity_id,left(a.action_type,120),a.created_at,
      (select u.id from public.app_users u where u.id=a.actor_user_id and u.company_id=a.company_id),
      a.actor_name,a.actor_role)
    on conflict(id) do nothing;
  insert into public.record_history_fields(event_id,field,old_value,new_value,confidential)
  select a.id, key, before_row->key, after_row->key,
    key ~ '(cost|margin|profit|price|amount|rate|total|credit|discount)'
  from (select jsonb_object_keys(before_row) as key union select jsonb_object_keys(after_row)) k
  where before_row->key is distinct from after_row->key
    and (key in ('status','current_stage','stage','approval_status','approval_step','delivery_status','payment_status','priority',
      'role','is_active','quantity','net_weight_kg','quantity_kg','actual_weight_kg','expected_dispatch_date',
      'dispatch_date','inspection_date','quantity_checked_kg','surface_finish_ok','inspection_result','alloy','temper',
      'billet_count','billet_length_mm','profile_code','die_number','order_number','quote_number','invoice_number',
      'batch_number','purchase_order_number','po_number','payment_date','sessions','authenticators')
      or key in ('unit_cost','cost_per_kg','landed_cost_per_kg','unit_rate','quoted_rate','rate_per_kg','unit_price',
        'estimated_profit_percent','gross_margin','grand_total','amount','total_amount','balance_amount','discount_amount','credit_limit'))
    and coalesce(jsonb_typeof(before_row->key),'null') in ('null','number','boolean','string')
    and coalesce(jsonb_typeof(after_row->key),'null') in ('null','number','boolean','string')
  on conflict(event_id,field) do nothing;
end;
$$;
revoke all on function private.project_record_history(public.audit_logs_enterprise) from public, anon, authenticated;

create function private.capture_record_history()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  perform private.project_record_history(new);
  return new;
end;
$$;
revoke all on function private.capture_record_history() from public, anon, authenticated;
create trigger fs_project_record_history after insert on public.audit_logs_enterprise
  for each row execute function private.capture_record_history();

do $$
declare
  entry public.audit_logs_enterprise%rowtype;
  source_table text;
begin
  for entry in select * from public.audit_logs_enterprise
    where entity_id is not null and private.history_source(entity_type) is not null
  loop
    perform private.project_record_history(entry);
  end loop;
  foreach source_table in array array['dies','customers','aluminium_profiles','production_jobs','vendors','machines',
    'foundry_batches','finishing_jobs','quality_inspections','packaging_jobs','purchase_orders',
    'expense_ledger','expense_payments','foundry_billets','outsourced_billet_batches','foundry_aluminium_scrap',
    'foundry_external_aluminium_sources','energy_readings','stock_transfers','profile_stock_batches','tasks','technical_drawings']
  loop
    if to_regclass(format('public.%I',source_table)) is not null and not exists(
      select from pg_trigger where tgrelid = to_regclass(format('public.%I',source_table))
        and tgfoid = 'private.audit_row_change()'::regprocedure
    ) then
      execute format('create trigger fs_record_history_audit after insert or update or delete on public.%I
        for each row execute function private.audit_row_change(%L)',source_table,source_table);
    end if;
  end loop;
end;
$$;

create trigger fs_staff_changes_audit after update of role, is_active, status on public.app_users
for each row when (old.role is distinct from new.role or old.is_active is distinct from new.is_active or old.status is distinct from new.status)
execute function private.audit_row_change('access');

create function private.audit_authority_approval()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.audit_logs_enterprise(company_id,actor_user_id,actor_name,actor_role,actor_company_id,
    action_type,module_name,entity_type,entity_id,change_summary,new_value,status)
  values(new.company_id,new.approver_id,new.approver_name,new.approver_role,new.company_id,
    case when new.completes then 'authority_approved' else 'authority_first_approval' end,'approvals',
    new.source_type,new.source_id,case when new.completes then 'Approval completed' else 'First approval recorded' end,
    jsonb_build_object('approval_step',new.step,'amount',new.amount),'success');
  return new;
end;
$$;
revoke all on function private.audit_authority_approval() from public, anon, authenticated;
create trigger fs_audit_authority_approval after insert on public.authority_approvals
  for each row execute function private.audit_authority_approval();
create trigger fs_audit_authority_rules after insert or update on public.authority_rules
  for each row execute function private.audit_row_change('approvals');
create trigger fs_audit_authority_delegations after insert or update on public.authority_delegations
  for each row execute function private.audit_row_change('approvals');

create function public.get_record_history(p_type text,p_id uuid,p_page integer default 1)
returns jsonb language sql stable security invoker set search_path = ''
as $$
  with page as (
    select e.id,e.action_type,e.occurred_at,e.actor_name,e.actor_role
    from public.record_history_events e
    where e.company_id = (select private.get_current_user_company_id())
      and e.entity_type = private.history_source(p_type) and e.entity_id = p_id
    order by e.occurred_at desc,e.id desc
    limit 11 offset (greatest(1,least(coalesce(p_page,1),10000))-1)*10
  )
  select jsonb_build_object('has_more',(select count(*) from page) > 10,
    'rows',coalesce((select jsonb_agg(to_jsonb(p) || jsonb_build_object('changes',coalesce((
      select jsonb_agg(jsonb_build_object('field',f.field,'old_value',f.old_value,'new_value',f.new_value) order by f.field)
      from public.record_history_fields f where f.event_id = p.id
    ),'[]'::jsonb)) order by p.occurred_at desc,p.id desc)
    from (select * from page order by occurred_at desc,id desc limit 10) p),'[]'::jsonb));
$$;
revoke all on function public.get_record_history(text,uuid,integer) from public, anon, authenticated;
grant execute on function public.get_record_history(text,uuid,integer) to authenticated;

alter table public.approval_decisions add column if not exists applied boolean not null default true;

create or replace function public.approval_inbox_command(p_command text, p_payload jsonb)
returns jsonb language plpgsql security definer set search_path = public, private as $$
declare
  v_actor uuid := auth.uid();
  v_company uuid := private.get_current_user_company_id();
  v_role text := private.get_current_user_role();
  v_name text;
  v_type text; v_source uuid; v_version text; v_decision text; v_note text; v_request uuid;
  v_existing public.approval_decisions%rowtype;
  v_quote public.quotes%rowtype; v_expense public.expense_ledger%rowtype;
  v_applied boolean := true;
  v_current text; v_requester uuid; v_reference text; v_page integer; v_total bigint; v_rows jsonb;
begin
  if v_actor is null or v_company is null then raise exception 'Authentication required' using errcode = '42501'; end if;
  if jsonb_typeof(p_payload) is distinct from 'object' then raise exception 'Invalid approval request'; end if;
  select coalesce(nullif(full_name, ''), 'Employee') into v_name from public.app_users
  where id = v_actor and company_id = v_company and role = v_role and is_active and dealer_id is null;
  if not found or p_command not in ('inbox.list','inbox.decide','inbox.history') or v_role not in ('owner','admin','sales_manager','accounts') then
    raise exception 'This action is not permitted for your role' using errcode = '42501';
  end if;

  if p_command = 'inbox.decide' then
    v_type := p_payload ->> 'source_type';
    v_source := (p_payload ->> 'source_id')::uuid;
    v_version := p_payload ->> 'version';
    v_decision := p_payload ->> 'decision';
    v_note := nullif(btrim(coalesce(p_payload ->> 'note', '')), '');
    v_request := (p_payload ->> 'request_id')::uuid;
    if v_type not in ('quote','expense') or v_source is null or v_version is null or v_version !~ '^[0-9a-f]{32}$'
       or v_decision not in ('approve','reject','clarify') or v_request is null then
      raise exception 'Choose a request, its version and a decision';
    end if;
    if v_note is not null and (length(v_note) > 1000 or v_note ~ '[[:cntrl:]]') then raise exception 'Keep the note under 1,000 characters'; end if;
    if v_decision in ('reject','clarify') and length(coalesce(v_note, '')) < 5 then
      raise exception 'Explain the rejection or the question for the requester';
    end if;

    -- Idempotent retry of the same decision.
    select * into v_existing from public.approval_decisions where company_id = v_company and request_id = v_request;
    if found then
      if v_existing.source_type <> v_type or v_existing.source_id <> v_source or v_existing.decision <> v_decision or v_existing.version <> v_version or v_existing.actor_id <> v_actor then
        raise exception 'The request identity was already used for different details';
      end if;
      return jsonb_build_object('id', v_existing.id, 'decision', v_existing.decision, 'replayed', true, 'applied', v_existing.applied);
    end if;

    if v_type = 'quote' then
      select * into v_quote from public.quotes where id = v_source and company_id = v_company and deleted_at is null for update;
      if not found then raise exception 'Approval request is unavailable'; end if;
      if not private.approval_role_allowed(v_role, 'quote', v_quote.low_margin_approval_required, v_quote.grand_total) then
        raise exception 'Only owners and admins may decide low-margin quotations' using errcode = '42501';
      end if;
      v_current := private.approval_quote_version(v_quote);
      v_requester := v_quote.created_by;
      v_reference := v_quote.quote_number;
      if v_quote.status <> 'internal_review' then raise exception 'This request was already decided. Refresh the inbox'; end if;
    else
      select * into v_expense from public.expense_ledger where id = v_source and company_id = v_company and deleted_at is null for update;
      if not found then raise exception 'Approval request is unavailable'; end if;
      if not private.approval_role_allowed(v_role, 'expense', null, v_expense.total_amount) then
        raise exception 'Expenses above Rs 25,000 need owner or admin approval' using errcode = '42501';
      end if;
      v_current := private.approval_expense_version(v_expense);
      v_requester := v_expense.created_by;
      v_reference := v_expense.expense_number;
      if v_expense.approval_status <> 'pending_approval' then raise exception 'This request was already decided. Refresh the inbox'; end if;
    end if;
    if v_current <> v_version then raise exception 'This request changed since you opened it. Review the current version before deciding'; end if;
    if v_requester = v_actor and v_role <> 'owner' then raise exception 'You cannot decide your own request' using errcode = '42501'; end if;

    if v_decision = 'clarify' then
      if v_requester is not null and exists (select 1 from public.app_users where id = v_requester and company_id = v_company and is_active) then
        insert into public.notifications(company_id, recipient_user_id, notification_type, severity, title, body, related_entity_type, related_entity_id, is_read, created_by, action_link, entity_reference)
        values (v_company, v_requester, 'approval_clarification', 'warning', concat('Clarification needed: ', coalesce(v_reference, v_type)), v_note,
          v_type, v_source, false, v_actor, case v_type when 'quote' then '/quotes/' || v_source else '/expenses/' || v_source end, v_reference);
      end if;
    elsif v_type = 'quote' then
      if v_decision = 'approve' then
        if not exists (select 1 from public.quote_items where company_id = v_company and quote_id = v_source)
           or exists (select 1 from public.quote_items where company_id = v_company and quote_id = v_source and costing_complete is not true) then
          raise exception 'Complete the costing on every quotation line before approving';
        end if;
        update public.quotes set status = 'approved_for_sending', approved_by = v_actor, approved_at = now(), approval_notes = coalesce(v_note, approval_notes)
        where id = v_source and company_id = v_company returning (status = 'approved_for_sending') into v_applied;
      else
        update public.quotes set status = 'draft', approved_by = null, approved_at = null, approval_notes = v_note
        where id = v_source and company_id = v_company;
      end if;
    else
      perform private.transition_expense_approval(v_source, v_decision, v_note);
      if v_decision = 'approve' then
        select approval_status = 'approved' into v_applied from public.expense_ledger where id=v_source and company_id=v_company;
      end if;
    end if;

    insert into public.approval_decisions(company_id, request_id, source_type, source_id, source_reference, version, decision, note, actor_id, actor_name, actor_role, applied)
    values (v_company, v_request, v_type, v_source, v_reference, v_version, v_decision, v_note, v_actor, v_name, v_role, v_applied)
    returning * into v_existing;
    return jsonb_build_object('id', v_existing.id, 'decision', v_decision, 'replayed', false, 'applied', v_applied);

  elsif p_command = 'inbox.history' then
    v_page := coalesce((p_payload ->> 'page')::integer, 1);
    if v_page < 1 or v_page > 100000 then raise exception 'Invalid page'; end if;
    select count(*) into v_total from public.approval_decisions where company_id = v_company and (v_role in ('owner','admin') or actor_id = v_actor);
    select coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb) into v_rows from (
      select id, source_type, source_id, source_reference, decision, note, actor_name, actor_role, decided_at, applied
      from public.approval_decisions where company_id = v_company and (v_role in ('owner','admin') or actor_id = v_actor)
      order by decided_at desc, id limit 10 offset (v_page - 1) * 10) r;
    return jsonb_build_object('rows', v_rows, 'total_count', v_total);
  end if;

  -- inbox.list: pending requests this employee may decide, oldest first.
  v_type := nullif(p_payload ->> 'type', '');
  v_page := coalesce((p_payload ->> 'page')::integer, 1);
  if (v_type is not null and v_type not in ('quote','expense')) or v_page < 1 or v_page > 100000 then raise exception 'Invalid inbox request'; end if;
  with pending as (
    select 'quote'::text as source_type, q.id as source_id, q.quote_number as reference, q.updated_at as requested_at, q.created_by as requester_id,
      coalesce(nullif(c.company_name, ''), c.customer_name) as counterparty, q.grand_total as amount, q.low_margin_approval_required as low_margin,
      q.estimated_profit_percent as profit_percent, q.revision_number as revision, null::text as category, q.notes as detail,
      private.approval_quote_version(q) as version
    from public.quotes q left join public.customers c on c.id = q.customer_id and c.company_id = v_company
    where q.company_id = v_company and q.deleted_at is null and q.status = 'internal_review'
      and private.approval_role_allowed(v_role, 'quote', q.low_margin_approval_required, q.grand_total)
    union all
    select 'expense', e.id, e.expense_number, e.updated_at, e.created_by, coalesce(e.vendor_name_snapshot, v.vendor_name), e.total_amount, null, null, null,
      e.expense_category, e.description, private.approval_expense_version(e)
    from public.expense_ledger e left join public.vendors v on v.id = e.vendor_id and v.company_id = v_company
    where e.company_id = v_company and e.deleted_at is null and e.approval_status = 'pending_approval'
      and private.approval_role_allowed(v_role, 'expense', null, e.total_amount)
  ), filtered as (select * from pending where v_type is null or source_type = v_type)
  select (select count(*) from filtered),
    coalesce((select jsonb_agg(jsonb_build_object(
        'source_type', f.source_type, 'source_id', f.source_id, 'reference', f.reference, 'requested_at', f.requested_at,
        'requester_name', u.full_name, 'counterparty', f.counterparty, 'amount', f.amount, 'low_margin', f.low_margin, 'profit_percent', f.profit_percent,
        'revision', f.revision, 'category', f.category, 'detail', left(f.detail, 300), 'version', f.version,
        'first_approver', first.approver_name,
        'can_decide', not coalesce((f.requester_id = v_actor and v_role <> 'owner') or first.approver_id = v_actor, false),
        'blocked_reason', case when first.approver_id = v_actor then 'A different colleague must give the second approval'
          when coalesce(f.requester_id = v_actor and v_role <> 'owner', false) then 'Your own request' end,
        'clarifications', (select count(*) from public.approval_decisions d where d.company_id = v_company and d.source_type = f.source_type and d.source_id = f.source_id and d.decision = 'clarify'),
        'last_clarification', (select jsonb_build_object('note', d.note, 'by', d.actor_name, 'at', d.decided_at) from public.approval_decisions d
          where d.company_id = v_company and d.source_type = f.source_type and d.source_id = f.source_id and d.decision = 'clarify' order by d.decided_at desc, d.id limit 1)
      ) order by f.requested_at, f.source_id)
      from (select * from filtered order by requested_at, source_id limit 10 offset (v_page - 1) * 10) f
      left join public.app_users u on u.id = f.requester_id and u.company_id = v_company
      left join lateral (
        select a.approver_id,a.approver_name from public.authority_approvals a
        join public.authority_rules r on r.id=a.rule_id and r.company_id=v_company and r.retired_at is null
        where a.company_id=v_company and a.source_type=f.source_type and a.source_id=f.source_id
          and a.source_version=f.version and a.step=1 and not a.completes
        order by a.approved_at desc,a.id desc limit 1
      ) first on true), '[]'::jsonb)
  into v_total, v_rows;
  return jsonb_build_object('rows', v_rows, 'total_count', v_total);
end;
$$;
revoke all on function public.approval_inbox_command(text, jsonb) from public, anon;
grant execute on function public.approval_inbox_command(text, jsonb) to authenticated;

create function private.expense_authority_configured(p_company uuid)
returns boolean language sql stable security definer set search_path=''
as $$ select exists (select 1 from public.authority_rules where company_id=p_company
  and transaction_type='expense' and retired_at is null); $$;
revoke all on function private.expense_authority_configured(uuid) from public,anon,authenticated;

create function private.authorize_purchase_issue(p_order public.purchase_orders)
returns boolean language plpgsql security definer set search_path=''
as $$
declare
  amount numeric;
  version text;
begin
  if not exists (select 1 from public.authority_rules where company_id=p_order.company_id
    and transaction_type='purchase_order' and retired_at is null) then return true; end if;
  select greatest(0,coalesce(sum(round(l.ordered_quantity*l.unit_rate,2)
    +round(l.ordered_quantity*l.unit_rate*l.gst_percent/100,2)),0)
    +p_order.expected_freight_amount-p_order.expected_discount_amount),
    md5(p_order.request_hash || coalesce(string_agg(md5(to_jsonb(l)::text),'|' order by l.line_number),''))
    into amount,version from public.purchase_order_lines l
    where l.company_id=p_order.company_id and l.purchase_order_id=p_order.id;
  return private.authority_enforce(p_order.company_id,'purchase_order','purchase_order',
    p_order.id,version,version,amount,p_order.created_by);
end;
$$;
revoke all on function private.authorize_purchase_issue(public.purchase_orders) from public,anon,authenticated;

create function private.authorize_credit_override(p_hold public.order_credit_holds,p_exposure jsonb)
returns boolean language plpgsql security definer set search_path=''
as $$
declare
  amount numeric := greatest((p_exposure->>'exposure')::numeric,p_hold.exposure);
  version text := md5(concat_ws('|',p_hold.id,amount,p_exposure->>'credit_limit',p_exposure->>'overdue_beyond_grace'));
begin
  return private.authority_enforce(p_hold.company_id,'credit_limit_override','order',
    p_hold.order_id,version,version,amount,p_hold.requested_by);
end;
$$;
revoke all on function private.authorize_credit_override(public.order_credit_holds,jsonb) from public,anon,authenticated;

do $authority$
declare
  purchase text := pg_get_functiondef('public.purchase_lifecycle_command(text,jsonb)'::regprocedure);
  credit text := pg_get_functiondef('public.ap_credit(text,jsonb)'::regprocedure);
  expense text := pg_get_functiondef('private.transition_expense_approval(uuid,text,text)'::regprocedure);
  expense_policy text := pg_get_functiondef('public.apply_expense_approval_policy()'::regprocedure);
  wrapped_purchase regprocedure := to_regprocedure('private.ap7_purchase_lifecycle_v1(text,jsonb)');
  issue_anchor constant text := $issue$update public.purchase_orders set status='open',updated_by=v_actor,updated_at=now() where id=v_order.id and company_id=v_company;$issue$;
  credit_anchor constant text := $credit$      update public.order_credit_holds set status = 'approved', decided_by = c.actor_id, decided_at = clock_timestamp(), decision_note = v_note,$credit$;
  expense_submit_anchor constant text := 'if v_expense.total_amount <= private.expense_approval_threshold() then';
  expense_state_anchor constant text := 'perform private.set_expense_approval_state(v_expense.id, v_company_id, v_next, v_note, v_approved);';
  expense_policy_anchor constant text := 'if new.total_amount > 0 and new.total_amount <= private.expense_approval_threshold()';
begin
  -- Autopilot batch 7 retains the issue transaction behind the public price-evidence check.
  if strpos(purchase,issue_anchor)=0 and strpos(purchase,'private.ap7_purchase_lifecycle_v1(p_command, p_payload)')>0
    and wrapped_purchase is not null then
    purchase := pg_get_functiondef(wrapped_purchase);
  end if;
  if strpos(purchase,issue_anchor)=0 or strpos(credit,credit_anchor)=0
  then raise exception 'Review purchase and credit command entry points before applying authority'; end if;
  if strpos(expense,expense_submit_anchor)=0 or strpos(expense,expense_state_anchor)=0
    or strpos(expense_policy,expense_policy_anchor)=0
  then raise exception 'Review expense workflow entry points before applying authority'; end if;
  execute replace(purchase,issue_anchor,$issue$
    if not private.authorize_purchase_issue(v_order) then
      return jsonb_build_object('kind','order_approval_pending','id',v_order.id,'po_number',v_order.po_number);
    end if;
$issue$ || issue_anchor);
  execute replace(credit,credit_anchor,$credit$
      if not private.authorize_credit_override(h,e) then
        return private.ap3_hold_row(h,c.role,c.actor_id) || jsonb_build_object('authority_pending',true);
      end if;
$credit$ || credit_anchor);
  expense := replace(expense,expense_submit_anchor,
    'if v_expense.total_amount <= private.expense_approval_threshold() and not private.expense_authority_configured(v_company_id) then');
  execute replace(expense,expense_state_anchor,expense_state_anchor || $verified$
  select approval_status into v_next from public.expense_ledger where id=v_expense.id and company_id=v_company_id;
  if p_action='approve' and v_next='pending_approval' then
    return jsonb_build_object('expense_id',v_expense.id,'approval_status',v_next,'authority_pending',true);
  end if;
$verified$);
  execute replace(expense_policy,expense_policy_anchor,expense_policy_anchor ||
    ' and not private.expense_authority_configured(new.company_id)');
end;
$authority$;

notify pgrst, 'reload schema';
commit;
