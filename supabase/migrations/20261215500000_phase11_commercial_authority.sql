-- Phase 11 (§32–36) commercial, financial and costing intelligence.
--
-- Re-audit first: leads, enquiries, follow-ups, revisions, validity, outcomes, samples, floors, credit limits and holds,
-- metal bookings and exposure snapshots, job costing with evidence (fs12), bank statements, three-way match approvals,
-- Tally export and reconciliation, period locks, e-invoice and e-way exports all exist. This migration adds:
--   §36  the four transaction types the authority register defined but did not enforce (discount, payment, quality
--        concession, price override), payment releases with maker-checker, expiry, rejection reasons, escalation
--        listing and an emergency release that must be reviewed afterwards; a coverage read and versioned policy history.
--   §33  a per-order metal exposure register that keeps customer acceptance, advance received, metal reserved and price
--        protection apart.
--   §34  profitability by dimension from the existing job costing, with contribution, gross and (when an overhead rate is
--        set) net margin, counting only fully evidenced jobs as profit and reporting the rest as missing evidence.
-- Nothing existing is dropped. Enforcement of a type starts only when the owner publishes a rule for it.
begin;

-- ---------------------------------------------------------------- settings
create table public.commercial_control_settings (
  company_id uuid primary key references public.companies(id) on delete cascade,
  approval_valid_days integer not null default 7 check (approval_valid_days between 1 and 30),
  escalate_after_hours integer not null default 24 check (escalate_after_hours between 1 and 168),
  overhead_per_kg numeric(12, 2) check (overhead_per_kg is null or overhead_per_kg >= 0),
  reason text not null check (length(btrim(reason)) between 5 and 300),
  updated_by uuid not null,
  updated_at timestamptz not null default now(),
  foreign key (company_id, updated_by) references public.app_users(company_id, id)
);
alter table public.commercial_control_settings enable row level security;
revoke all on public.commercial_control_settings from public, anon, authenticated;

create function private.p11_settings(p_company uuid)
returns table(approval_valid_days integer, escalate_after_hours integer, overhead_per_kg numeric, configured boolean)
language sql stable security definer set search_path = pg_catalog as $$
  select coalesce(s.approval_valid_days, 7), coalesce(s.escalate_after_hours, 24), s.overhead_per_kg, s.company_id is not null
  from (select 1) x left join public.commercial_control_settings s on s.company_id = p_company;
$$;

-- ---------------------------------------------------------------- payment releases (§35/§36)
create table public.payment_release_requests (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references public.companies(id) on delete cascade,
  expense_id uuid not null references public.expense_ledger(id) on delete restrict,
  amount numeric(16, 2) not null check (amount > 0),
  reason text not null check (length(btrim(reason)) between 5 and 300),
  requested_by uuid not null,
  requested_at timestamptz not null default now(),
  status text not null default 'requested' check (status in ('requested', 'approved', 'rejected', 'cancelled', 'used')),
  decided_by uuid,
  decided_at timestamptz,
  decision_note text check (decision_note is null or length(btrim(decision_note)) between 3 and 300),
  expires_at timestamptz,
  emergency boolean not null default false,
  reviewed_by uuid,
  reviewed_at timestamptz,
  review_note text check (review_note is null or length(btrim(review_note)) between 5 and 300),
  used_payment_id uuid,
  used_at timestamptz,
  foreign key (company_id, requested_by) references public.app_users(company_id, id),
  check (status not in ('approved', 'used') or (decided_by is not null and expires_at is not null)),
  check (status <> 'rejected' or decision_note is not null),
  check (status <> 'used' or used_payment_id is not null),
  check (not emergency or (status in ('approved', 'used') and length(btrim(reason)) >= 20)),
  check (reviewed_by is null or (emergency and reviewed_by <> decided_by))
);
create index payment_release_requests_expense_idx on public.payment_release_requests(company_id, expense_id, status);
create index payment_release_requests_status_idx on public.payment_release_requests(company_id, status, requested_at desc);
alter table public.payment_release_requests enable row level security;
revoke all on public.payment_release_requests from public, anon, authenticated;

-- A supplier payment needs an approved, unexpired, unused release of at least its amount once the owner has published a
-- payment rule. Without a rule, payments are recorded as before.
create function private.p11_payment_guard() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare r public.payment_release_requests;
begin
  if not exists (select 1 from public.authority_rules a where a.company_id = new.company_id and a.transaction_type = 'payment' and a.retired_at is null) then
    return new;
  end if;
  select * into r from public.payment_release_requests p
  where p.company_id = new.company_id and p.expense_id = new.expense_ledger_id and p.status = 'approved'
    and p.expires_at > clock_timestamp() and p.amount >= new.amount_paid
  order by p.amount, p.decided_at limit 1 for update;
  if r.id is null then
    raise exception 'AP: Paying INR % on this expense needs an approved payment release of at least that amount (Approval authority, payment releases).',
      to_char(new.amount_paid, 'FM999999999990.00') using errcode = '42501';
  end if;
  update public.payment_release_requests set status = 'used', used_payment_id = new.id, used_at = clock_timestamp() where id = r.id;
  return new;
end $$;
create trigger zz_p11_payment_release before insert on public.expense_payments
  for each row execute function private.p11_payment_guard();

-- ---------------------------------------------------------------- discount (§36)
-- Whoever completes a quotation's approval must also hold discount authority for the quotation's total line discount.
-- When the discount band needs a second person, the quotation's own first approver counts if their role qualifies;
-- otherwise the quotation is held once (like the quotation guard) until a different qualifying person approves it.
create function private.p11_discount_guard() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare v_discount numeric; v jsonb; v_actor uuid := auth.uid(); v_version text; v_hold public.quotes; v_first_id uuid;
  v_second text[]; v_first_roles text[]; v_name text; v_role text;
begin
  if not (old.status = 'internal_review' and new.status = 'approved_for_sending') or v_actor is null then return new; end if;
  select coalesce(sum(greatest(coalesce(qi.discount, 0), 0)), 0) into v_discount
  from public.quote_items qi where qi.company_id = old.company_id and qi.quote_id = old.id;
  if v_discount <= 0 then return new; end if;
  v := private.authority_check(old.company_id, 'discount', v_discount, v_actor, old.created_by);
  if not coalesce((v ->> 'configured')::boolean, false) then return new; end if;
  if not (v ->> 'allowed')::boolean then
    raise exception 'AP: Discount of INR %: %', to_char(v_discount, 'FM999999999990.00'), v ->> 'reason' using errcode = '42501';
  end if;
  v_version := private.approval_quote_version(old);
  select coalesce(nullif(btrim(full_name), ''), email) into v_name from public.app_users where id = v_actor and company_id = old.company_id;
  v_role := v ->> 'role'; -- the delegator's role when standing in
  if coalesce((v ->> 'requires_second')::boolean, false) then
    -- Two people: a first approver in the band's approver roles (this discount's earlier step, or the quotation's own first
    -- approval of this version), then a different person in the second-approver roles.
    v_second := array(select jsonb_array_elements_text(v -> 'second_roles'));
    select approver_roles into v_first_roles from public.authority_rules where id = (v ->> 'rule_id')::uuid;
    if v_role = any(v_second) or (v ->> 'via_delegation') is not null then
      select a.id into v_first_id from public.authority_approvals a
      where a.company_id = old.company_id and a.source_id = old.id and a.source_type in ('quote', 'quote_discount') and a.step = 1 and not a.completes
        and a.source_version = v_version and a.approver_id <> v_actor and (a.approver_role = any(v_first_roles) or a.via_delegation is not null)
      order by a.approved_at desc limit 1;
    end if;
    if v_first_id is null then
      if exists (select 1 from public.authority_approvals a where a.company_id = old.company_id and a.source_id = old.id and a.source_type = 'quote_discount'
          and a.step = 1 and not a.completes and a.source_version = v_version and a.approver_id = v_actor) then
        raise exception 'AP: A second, different person must approve this discount.' using errcode = '42501';
      end if;
      v_hold := old; v_hold.updated_at := clock_timestamp();
      insert into public.authority_approvals(company_id, transaction_type, source_type, source_id, source_version, amount, rule_id, step, completes,
        approver_id, approver_name, approver_role, via_delegation, requester_id)
      values (old.company_id, 'discount', 'quote_discount', old.id, private.approval_quote_version(v_hold), v_discount, (v ->> 'rule_id')::uuid, 1, false,
        v_actor, v_name, v_role, (v ->> 'via_delegation')::uuid, old.created_by);
      return v_hold;
    end if;
  end if;
  insert into public.authority_approvals(company_id, transaction_type, source_type, source_id, source_version, amount, rule_id, step, completes,
    approver_id, approver_name, approver_role, via_delegation, requester_id)
  values (old.company_id, 'discount', 'quote_discount', old.id, v_version, v_discount, (v ->> 'rule_id')::uuid,
    case when coalesce((v ->> 'requires_second')::boolean, false) then 2 else 1 end, true, v_actor, v_name, v_role, (v ->> 'via_delegation')::uuid, old.created_by);
  return new;
end $$;
create trigger zz_p11_authority_discount before update on public.quotes
  for each row execute function private.p11_discount_guard();

-- ---------------------------------------------------------------- price override (§36)
-- Approving a below-floor exception is a price override worth the shortfall (floor − conversion rate) × kg.
create function private.p11_floor_guard() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
declare v_amount numeric;
begin
  if not (old.status = 'requested' and new.status = 'approved') then return new; end if;
  select coalesce(round(sum(greatest((l ->> 'floor')::numeric - (l ->> 'rate')::numeric, 0) * coalesce((l ->> 'kg')::numeric, 0)), 2), 0)
  into v_amount from jsonb_array_elements(coalesce(old.lines, '[]'::jsonb)) l;
  if not private.authority_enforce(old.company_id, 'price_override', 'quote_floor_exception', old.id, old.lines_fingerprint, old.lines_fingerprint,
      v_amount, old.requested_by) then
    return old; -- first of two approvals: the request keeps waiting
  end if;
  return new;
end $$;
create trigger zz_p11_authority_price_override before update on public.quote_floor_exceptions
  for each row execute function private.p11_floor_guard();

-- ---------------------------------------------------------------- quality concession (§36)
-- Concessions carry no money amount, so a concession rule is decided by its band starting at INR 0 (roles only).
create function private.p11_concession_guard() returns trigger
language plpgsql security definer set search_path = pg_catalog as $$
begin
  if not (old.approved_at is null and new.approved_at is not null) then return new; end if;
  if not private.authority_enforce(old.company_id, 'concession', 'quality_concession', old.id, 'request', 'request', 0, old.requested_by) then
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (old.company_id, auth.uid(), 'authority.first_approval_recorded', 'quality_concession', old.id,
      jsonb_build_object('note', 'A second, different approver must approve this concession before it applies.'));
    return old;
  end if;
  return new;
end $$;
create trigger zz_p11_authority_concession before update on public.quality_concessions
  for each row execute function private.p11_concession_guard();

revoke all on function private.p11_settings(uuid), private.p11_payment_guard(), private.p11_discount_guard(), private.p11_floor_guard(),
  private.p11_concession_guard() from public, anon, authenticated;

-- fs_authority: rules may now be published for every transaction type; approver roles follow each workflow.
CREATE OR REPLACE FUNCTION public.fs_authority(p_command text, p_payload jsonb DEFAULT '{}'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'private'
AS $function$
declare
  c record; v_type text; v_min numeric; v_max numeric; v_roles text[]; v_second numeric; v_second_roles text[]; v_reason text; v_id uuid;
  v_from uuid; v_to uuid; v_start date; v_end date; v_types text[]; v_month date; v_valid text[];
  v_allowed constant text[] := array['owner','admin','sales_manager','accounts','factory_manager','production_manager','inventory_manager','dispatch_manager','quality'];
  -- Types whose approvals are decided in the approval inbox today, and the roles that can open it (approval_inbox_command).
  -- Phase 11: every transaction type in the register is connected to enforcement.
  v_enforced constant text[] := array['quote','low_margin_quote','expense','purchase_order','credit_limit_override','write_off','stock_adjustment',
    'discount','payment','concession','price_override'];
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
    v_valid := case when v_type in ('purchase_order','credit_limit_override','write_off','payment') then private.olo_finance_roles()
      when v_type = 'stock_adjustment' then private.fs_stock_approval_roles()
      when v_type = 'concession' then array['owner','admin','quality']
      when v_type = 'price_override' then array['owner','admin'] else v_inbox end;
    if not (v_roles <@ v_valid) or (v_second_roles is not null and not (v_second_roles <@ v_valid)) then
      if v_type in ('purchase_order','credit_limit_override','write_off','stock_adjustment','payment','concession','price_override') then
        raise exception 'AP: Choose approvers with access to this workflow: %.', array_to_string(v_valid, ', ');
      end if;
      raise exception 'AP: Quotation and expense approvals are decided in the approval inbox, so choose from owner, admin, sales_manager and accounts.';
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
    if 'write_off' = any(v_types)
      and not exists (select 1 from public.app_users where id = v_to and company_id = c.company_id and role = any(private.olo_finance_roles())) then
      raise exception 'AP: Write-off delegation requires a stand-in with access to payment follow-up.';
    end if;
    if (v_types is null or 'stock_adjustment' = any(v_types))
      and not exists (select 1 from public.app_users where id = v_to and company_id = c.company_id and role = any(private.fs_stock_approval_roles())) then
      raise exception 'AP: Stock adjustment delegation requires a stand-in with access to stock corrections.';
    end if;
    if (v_types is null or v_types && array['quote','low_margin_quote','expense','purchase_order','credit_limit_override','write_off'])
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
          'reference', coalesce(q.quote_number, e.expense_number, p.po_number, o.order_number, writeoff_invoice.invoice_number, adjusted_item.item_code), 'amount', a.amount, 'step', a.step, 'completes', a.completes, 'approver', a.approver_name, 'role', a.approver_role,
          'delegated', a.via_delegation is not null, 'requester', ru.full_name) order by a.approved_at desc)
        from public.authority_approvals a
        left join public.quotes q on a.source_type = 'quote' and q.id = a.source_id
        left join public.expense_ledger e on a.source_type = 'expense' and e.id = a.source_id
        left join public.purchase_orders p on a.source_type = 'purchase_order' and p.id = a.source_id and p.company_id=a.company_id
        left join public.orders o on a.source_type = 'order' and o.id = a.source_id and o.company_id=a.company_id
        left join public.receivable_exceptions x on a.source_type = 'receivable_exception' and (x.company_id,x.id) = (a.company_id,a.source_id)
        left join public.invoices writeoff_invoice on (writeoff_invoice.company_id,writeoff_invoice.id) = (x.company_id,x.invoice_id)
        left join public.stock_adjustment_requests adjustment on a.source_type = 'stock_adjustment_request' and (adjustment.company_id,adjustment.id) = (a.company_id,a.source_id)
        left join public.inventory_items adjusted_item on (adjusted_item.company_id,adjusted_item.id) = (adjustment.company_id,adjustment.item_id)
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
$function$;

-- ---------------------------------------------------------------- authority coverage (§36)
create function private.p11_coverage(p_company uuid) returns jsonb
language sql stable security definer set search_path = pg_catalog as $$
  with t(ord, type, label, enforced_at) as (values
    (1, 'quote', 'Quotation approval', 'Approval inbox: internal review to approved for sending'),
    (2, 'low_margin_quote', 'Low-margin quotation', 'Approval inbox: quotations flagged for low margin'),
    (3, 'discount', 'Discount', 'Quotation approval: total line discount; the approver must hold discount authority'),
    (4, 'price_override', 'Price override', 'Below-floor exception decision: shortfall against the floor x kg'),
    (5, 'expense', 'Expense', 'Approval inbox: expense pending approval to approved'),
    (6, 'payment', 'Payment', 'Supplier payment: needs an approved payment release of at least the amount'),
    (7, 'purchase_order', 'Purchase order', 'Purchase order issue'),
    (8, 'credit_limit_override', 'Credit-limit override', 'Releasing an order credit hold'),
    (9, 'write_off', 'Write-off', 'Receivable write-off'),
    (10, 'stock_adjustment', 'Stock adjustment', 'Approving a stock adjustment request'),
    (11, 'concession', 'Quality concession', 'Approving a quality concession (roles only: no money amount)')
  ), s as (select * from private.p11_settings(p_company))
  select jsonb_build_object(
    'types', (select jsonb_agg(jsonb_build_object('type', t.type, 'label', t.label, 'enforced_at', t.enforced_at,
        'rules', (select count(*) from public.authority_rules r where r.company_id = p_company and r.transaction_type = t.type and r.retired_at is null),
        'versions', (select count(*) from public.authority_rules r where r.company_id = p_company and r.transaction_type = t.type),
        'approvals_30d', (select count(*) from public.authority_approvals a where a.company_id = p_company and a.transaction_type = t.type and a.completes
          and a.approved_at > clock_timestamp() - interval '30 days'),
        'awaiting_second', (select count(*) from public.authority_approvals a where a.company_id = p_company and a.transaction_type = t.type and a.step = 1 and not a.completes
          and not exists (select 1 from public.authority_approvals b where b.company_id = a.company_id and b.source_type = a.source_type and b.source_id = a.source_id
            and b.completes and b.approved_at > a.approved_at)))
      order by t.ord) from t),
    'escalated', (
      select coalesce(jsonb_agg(x order by x ->> 'since'), '[]'::jsonb) from (
        select jsonb_build_object('kind', 'second_approval', 'type', a.transaction_type, 'source_type', a.source_type, 'source_id', a.source_id,
          'amount', a.amount, 'first_approver', a.approver_name, 'since', a.approved_at) x
        from public.authority_approvals a cross join s
        where a.company_id = p_company and a.step = 1 and not a.completes and a.approved_at < clock_timestamp() - make_interval(hours => s.escalate_after_hours)
          and a.approved_at > clock_timestamp() - interval '60 days'
          and not exists (select 1 from public.authority_approvals b where b.company_id = a.company_id and b.source_type = a.source_type and b.source_id = a.source_id
            and b.completes and b.approved_at > a.approved_at)
        union all
        select jsonb_build_object('kind', 'payment_release', 'type', 'payment', 'source_type', 'payment_release', 'source_id', p.id, 'amount', p.amount,
          'requested_by', u.full_name, 'since', p.requested_at)
        from public.payment_release_requests p cross join s left join public.app_users u on u.id = p.requested_by
        where p.company_id = p_company and p.status = 'requested' and p.requested_at < clock_timestamp() - make_interval(hours => s.escalate_after_hours)
        union all
        select jsonb_build_object('kind', 'floor_exception', 'type', 'price_override', 'source_type', 'quote_floor_exception', 'source_id', f.id,
          'since', f.requested_at)
        from public.quote_floor_exceptions f cross join s
        where f.company_id = p_company and f.status = 'requested' and f.requested_at < clock_timestamp() - make_interval(hours => s.escalate_after_hours)
        union all
        select jsonb_build_object('kind', 'concession', 'type', 'concession', 'source_type', 'quality_concession', 'source_id', k.id, 'since', k.requested_at)
        from public.quality_concessions k cross join s
        where k.company_id = p_company and k.approved_at is null and k.revoked_at is null and k.valid_until >= private.business_today()
          and k.requested_at < clock_timestamp() - make_interval(hours => s.escalate_after_hours)
        limit 50) e),
    'emergency_unreviewed', (select count(*) from public.payment_release_requests p where p.company_id = p_company and p.emergency and p.reviewed_at is null),
    'settings', (select jsonb_build_object('approval_valid_days', s.approval_valid_days, 'escalate_after_hours', s.escalate_after_hours) from s));
$$;

-- ---------------------------------------------------------------- metal exposure register (§33)
create function private.p11_metal_register(p_company uuid) returns table(
  order_id uuid, order_number text, customer_name text, basis text, basis_recorded boolean, open_kg numeric, uncovered_kg numeric,
  accepted text, accepted_at timestamptz, advance_received numeric, receipts_on_invoices numeric,
  reserved_billets integer, billet_allocation text, po_booked_kg numeric, external_booked_kg numeric,
  protected_kg numeric, protected_rate numeric, quoted_rate numeric, quoted_source text, quoted_rate_date date,
  alloy text, reference_rate numeric, reference_source text, reference_date date, movement_per_kg numeric, exposure numeric, notes text[])
language sql stable security definer set search_path = pg_catalog as $$
  with o as (select m.* from private.fs4_open_sales_metal(p_company) m),
  base as (
    select o.*, (select t2.basis from public.order_metal_terms t2 where t2.company_id = p_company and t2.order_id = o.order_id) recorded_basis, ord.quote_id, ord.billets_allocated, ord.billet_allocation_status, q.status quote_status, q.updated_at quote_updated_at, ord.created_at order_created_at,
      (select case when count(distinct upper(btrim(ap.alloy))) = 1 then max(upper(btrim(ap.alloy))) end
       from public.order_items oi join public.aluminium_profiles ap on ap.id = oi.profile_id and ap.company_id = oi.company_id
       where oi.company_id = p_company and oi.order_id = o.order_id and nullif(btrim(ap.alloy), '') is not null) alloy,
      (select t from public.quote_metal_terms t where t.company_id = p_company and t.quote_id = ord.quote_id order by t.revision_number desc limit 1) qt,
      (select coalesce(sum(b.quantity_kg) filter (where b.purchase_order_id is not null), 0) from public.metal_bookings b
        where b.company_id = p_company and b.order_id = o.order_id and b.status = 'open') po_kg,
      (select coalesce(sum(b.quantity_kg) filter (where b.purchase_order_id is null), 0) from public.metal_bookings b
        where b.company_id = p_company and b.order_id = o.order_id and b.status = 'open') ext_kg,
      (select round(sum(b.quantity_kg * b.rate_per_kg) / nullif(sum(b.quantity_kg), 0), 2) from public.metal_bookings b
        where b.company_id = p_company and b.order_id = o.order_id and b.status = 'open') lock_rate,
      (select coalesce(sum(c.amount - c.applied_amount), 0) from public.customer_on_account_credits c where c.company_id = p_company
        and c.customer_id = ord.customer_id and c.status = 'open') advance,
      (select coalesce(sum(p.amount), 0) from public.payments p join public.invoices i on i.id = p.invoice_id and i.company_id = p.company_id
        where p.company_id = p_company and i.order_id = o.order_id and p.reversed_at is null) on_invoices
    from o join public.orders ord on ord.id = o.order_id and ord.company_id = p_company
    left join public.quotes q on q.id = ord.quote_id and q.company_id = p_company
  ), ref as (
    select b.*, coalesce(
      (select jsonb_build_object('rate', r.rate, 'date', r.effective_from, 'source', 'approved billet rate for alloy ' || b.alloy) from public.costing_rates r
        where r.company_id = p_company and r.rate_type = 'billet' and r.basis = 'per_kg' and r.customer_id is null and upper(btrim(r.alloy)) = b.alloy
          and r.finishing_type is null and r.status = 'approved' and r.effective_from <= private.business_today()
          and (r.effective_to is null or r.effective_to >= private.business_today()) order by r.effective_from desc, r.id limit 1),
      (select jsonb_build_object('rate', g ->> 'rate', 'date', g ->> 'rate_date', 'source', g ->> 'source_name')
        from (select private.sales_metal_reference(p_company, private.business_today()) g) x where g ->> 'rate' is not null)) r
    from base b
  )
  select r.order_id, r.order_number, r.customer_name, r.basis, r.recorded_basis is not null, round(r.open_kg, 3), round(r.uncovered_kg, 3),
    case when r.quote_status in ('customer_approved', 'converted_to_order') then 'quotation_accepted'
         when r.quote_id is null then 'order_without_quotation' else 'quotation_' || coalesce(r.quote_status, 'unknown') end,
    case when r.quote_status in ('customer_approved', 'converted_to_order') then r.quote_updated_at else r.order_created_at end,
    round(r.advance, 2), round(r.on_invoices, 2), coalesce(r.billets_allocated, 0), coalesce(r.billet_allocation_status, 'not_recorded'),
    round(r.po_kg, 3), round(r.ext_kg, 3), round(r.po_kg + r.ext_kg, 3), r.lock_rate,
    (r.qt).base_rate_per_kg, (r.qt).source_name, (r.qt).rate_date, r.alloy,
    (r.r ->> 'rate')::numeric, r.r ->> 'source', (r.r ->> 'date')::date,
    round((r.r ->> 'rate')::numeric - (r.qt).base_rate_per_kg, 2),
    case when r.basis = 'fixed' and (r.r ->> 'rate') is not null and (r.qt).base_rate_per_kg is not null
      then round(greatest(r.uncovered_kg, 0) * ((r.r ->> 'rate')::numeric - (r.qt).base_rate_per_kg), 2) end,
    array_remove(array[
      case when r.recorded_basis is null then 'Metal basis is not recorded on the order, so it is treated as fixed price.' end,
      case when (r.qt).base_rate_per_kg is null then 'No quoted metal rate is recorded, so movement cannot be measured.' end,
      case when r.r is null then 'No approved reference rate is set for today.' end,
      case when r.basis = 'fixed' and r.uncovered_kg > 0 and r.advance > 0 then 'The customer has advance money on account, but it does not lock the metal price.' end,
      case when r.basis = 'fixed' and r.uncovered_kg > 0 and coalesce(r.billets_allocated, 0) > 0 then 'Billets are allocated from stock; their cost is not a price lock for the uncovered kg.' end,
      case when r.lines_missing_quantity > 0 then r.lines_missing_quantity || ' line(s) have no kg, so the open kg is understated.' end
    ], null)
  from ref r;
$$;

-- ---------------------------------------------------------------- profitability by dimension (§34)
create function private.p11_profit(p_company uuid, p_dimension text, p_from date, p_to date) returns table(
  key text, label text, jobs integer, evidenced_jobs integer, good_kg numeric, revenue numeric, variable_cost numeric, contribution numeric,
  conversion_die_cost numeric, gross numeric, overhead numeric, net numeric, estimated_jobs integer,
  unevidenced_jobs integer, unevidenced_kg numeric, missing jsonb)
language sql stable security definer set search_path = pg_catalog as $$
  with j as (select c.* from private.fs12_job_costs(p_company, p_from, p_to, null) c),
  d as (
    select j.*, pj.finishing_type, pj.source_line_id, o.branch_id, o.created_by order_creator, q.created_by quote_creator,
      ap.alloy, ap.product_family, cu.customer_type,
      (j.metal_basis ~* '(standard|estimate)' or j.conversion_basis ~* '(standard|estimate)' or j.finishing_basis ~* '(standard|estimate)'
        or j.packing_basis ~* '(standard|profile packing rate|estimate)' or j.die_basis ~* '(standard|estimate)') estimated
    from j left join public.production_jobs pj on pj.id = j.job_id and pj.company_id = p_company
    left join public.orders o on o.id = j.order_id and o.company_id = p_company
    left join public.quotes q on q.id = o.quote_id and q.company_id = p_company
    left join public.aluminium_profiles ap on ap.id = j.profile_id and ap.company_id = p_company
    left join public.customers cu on cu.id = j.customer_id and cu.company_id = p_company
  ), k as (
    select d.*,
      case p_dimension
        when 'order' then d.order_id::text when 'order_line' then d.source_line_id::text when 'customer' then d.customer_id::text
        when 'salesperson' then coalesce(d.quote_creator, d.order_creator)::text when 'profile' then d.profile_id::text when 'die' then d.die_id::text
        when 'alloy' then upper(nullif(btrim(d.alloy), '')) when 'press' then d.machine_id::text when 'route' then coalesce(d.finishing_type, 'mill')
        when 'segment' then nullif(btrim(d.product_family), '') when 'customer_type' then nullif(btrim(d.customer_type), '')
        when 'business_unit' then d.branch_id::text end gkey
    from d
  ), g as (
    select k.gkey, count(*)::integer jobs, count(*) filter (where k.complete and k.revenue is not null)::integer ev,
      sum(k.good_kg) filter (where k.complete and k.revenue is not null) kg,
      sum(k.revenue) filter (where k.complete and k.revenue is not null) rev,
      sum(coalesce(k.metal_cost, 0) + coalesce(k.energy_cost, 0) + coalesce(k.finishing_cost, 0) + coalesce(k.packing_cost, 0) + coalesce(k.freight_cost, 0)
          + coalesce(k.other_cost, 0) - coalesce(k.scrap_credit, 0)) filter (where k.complete and k.revenue is not null) var,
      sum(coalesce(k.conversion_cost, 0) + coalesce(k.die_cost, 0)) filter (where k.complete and k.revenue is not null) fixed,
      count(*) filter (where k.complete and k.revenue is not null and k.estimated)::integer est,
      count(*) filter (where not (k.complete and k.revenue is not null))::integer unev,
      coalesce(sum(k.good_kg) filter (where not (k.complete and k.revenue is not null)), 0) unev_kg,
      (select coalesce(jsonb_agg(jsonb_build_object('reason', m.reason, 'jobs', m.n) order by m.n desc), '[]'::jsonb) from (
        select x.reason, count(*) n from k k2 cross join lateral unnest(coalesce(k2.missing, '{}') || coalesce(k2.pending, '{}')
            || case when k2.revenue is null then array[coalesce(k2.revenue_basis, 'not invoiced')] else '{}'::text[] end) x(reason)
        where k2.gkey is not distinct from k.gkey and not (k2.complete and k2.revenue is not null) group by x.reason order by count(*) desc limit 5) m) missing
    from k group by k.gkey
  )
  select coalesce(g.gkey, 'none'),
    case when g.gkey is null then 'Not recorded' else coalesce(
      case p_dimension
        when 'order' then (select o.order_number from public.orders o where o.id::text = g.gkey)
        when 'order_line' then (select coalesce(nullif(oi.item_description, ''), nullif(oi.section_name, ''), 'Order line') || ' · ' || o.order_number
          from public.order_items oi join public.orders o on o.id = oi.order_id where oi.id::text = g.gkey)
        when 'customer' then (select coalesce(c.company_name, c.customer_name) from public.customers c where c.id::text = g.gkey)
        when 'salesperson' then (select coalesce(nullif(u.full_name, ''), u.email) from public.app_users u where u.id::text = g.gkey)
        when 'profile' then (select p.profile_code from public.aluminium_profiles p where p.id::text = g.gkey)
        when 'die' then (select d.die_number from public.dies d where d.id::text = g.gkey)
        when 'press' then (select m.machine_name from public.machines m where m.id::text = g.gkey)
        when 'business_unit' then (select b.branch_name from public.branches b where b.id::text = g.gkey)
        else replace(g.gkey, '_', ' ') end, g.gkey) end,
    g.jobs, g.ev, round(coalesce(g.kg, 0), 3), round(g.rev, 2), round(g.var, 2), round(g.rev - g.var, 2), round(g.fixed, 2),
    round(g.rev - g.var - g.fixed, 2),
    case when s.overhead_per_kg is not null and g.kg is not null then round(g.kg * s.overhead_per_kg, 2) end,
    case when s.overhead_per_kg is not null and g.kg is not null then round(g.rev - g.var - g.fixed - g.kg * s.overhead_per_kg, 2) end,
    g.est, g.unev, round(g.unev_kg, 3), g.missing
  from g cross join private.p11_settings(p_company) s;
$$;

revoke all on function private.p11_coverage(uuid), private.p11_metal_register(uuid), private.p11_profit(uuid, text, date, date) from public, anon, authenticated;

-- ---------------------------------------------------------------- the command
create function public.commercial_control_command(p_command text, p_payload jsonb default '{}'::jsonb)
returns jsonb language plpgsql security definer set search_path = pg_catalog as $$
declare a jsonb; company uuid; actor uuid; v_role text; v_name text; p jsonb := coalesce(p_payload, '{}'::jsonb);
  v_page integer := greatest(1, least(1000, coalesce(nullif(p ->> 'page', '')::integer, 1)));
  v_id uuid; r public.payment_release_requests; e public.expense_ledger; v_amount numeric; v_reason text; v_note text;
  v_done boolean; v_days integer; v_from date; v_to date; v_dim text; v_rows jsonb; v_total integer; v_status text;
  v_finance constant text[] := array['owner', 'admin', 'accounts'];
begin
  if p_command in ('coverage', 'policy.history') then
    a := private.olo_actor(private.olo_reader_roles());
  elsif p_command in ('payment.list', 'payment.candidates', 'payment.request', 'payment.cancel', 'payment.approve', 'payment.reject', 'payment.review', 'settings',
      'metal.register', 'profit.by') then
    a := private.olo_actor(private.p6_cost_roles());
  elsif p_command = 'payment.emergency' then
    a := private.olo_actor(array['owner', 'admin']);
  elsif p_command = 'settings.save' then
    a := private.olo_actor(array['owner']);
  else
    raise exception 'Unknown commercial control command %', p_command using errcode = '22023';
  end if;
  company := (a ->> 'company')::uuid; actor := (a ->> 'actor')::uuid; v_role := a ->> 'role'; v_name := a ->> 'name';

  if p_command = 'coverage' then
    v_rows := private.p11_coverage(company);
    if not (v_role = any(private.p6_cost_roles())) then -- amounts are for the roles that see money
      v_rows := jsonb_set(v_rows, '{escalated}', coalesce((select jsonb_agg(x - 'amount') from jsonb_array_elements(v_rows -> 'escalated') x), '[]'::jsonb));
    end if;
    return v_rows;

  elsif p_command = 'policy.history' then
    if coalesce(p ->> 'type', '') not in ('quote','low_margin_quote','expense','discount','credit_limit_override','stock_adjustment','write_off','purchase_order',
        'payment','concession','price_override') then
      raise exception 'Choose a transaction type' using errcode = '22023';
    end if;
    return jsonb_build_object('type', p ->> 'type', 'versions', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'min_amount', x.min_amount, 'max_amount', x.max_amount,
        'approver_roles', x.approver_roles, 'second_approver_from', x.second_approver_from, 'second_approver_roles', x.second_approver_roles, 'reason', x.reason,
        'created_by', x.created_by_name, 'created_at', x.created_at, 'retired_at', x.retired_at, 'retired_reason', x.retired_reason,
        'active', x.retired_at is null) order by (x.retired_at is null) desc, x.created_at desc, x.retired_at desc)
      from (select * from public.authority_rules where company_id = company and transaction_type = p ->> 'type' order by created_at desc limit 100) x), '[]'::jsonb));

  elsif p_command = 'settings' then
    return (select to_jsonb(s) from private.p11_settings(company) s);

  elsif p_command = 'settings.save' then
    v_reason := btrim(coalesce(p ->> 'reason', ''));
    if length(v_reason) not between 5 and 300 then raise exception 'Give a reason of 5 to 300 characters' using errcode = '22023'; end if;
    insert into public.commercial_control_settings(company_id, approval_valid_days, escalate_after_hours, overhead_per_kg, reason, updated_by, updated_at)
    values (company, (p ->> 'approval_valid_days')::integer, (p ->> 'escalate_after_hours')::integer, nullif(p ->> 'overhead_per_kg', '')::numeric, v_reason, actor, clock_timestamp())
    on conflict (company_id) do update set approval_valid_days = excluded.approval_valid_days, escalate_after_hours = excluded.escalate_after_hours,
      overhead_per_kg = excluded.overhead_per_kg, reason = excluded.reason, updated_by = excluded.updated_by, updated_at = excluded.updated_at;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (company, actor, 'commercial_control.settings_saved', 'commercial_control_settings', company, p - 'command');
    return (select to_jsonb(s) from private.p11_settings(company) s);

  elsif p_command = 'payment.list' then
    v_status := nullif(p ->> 'status', '');
    if v_status is not null and v_status not in ('requested', 'approved', 'expired', 'rejected', 'cancelled', 'used', 'emergency') then
      raise exception 'Unknown status filter' using errcode = '22023';
    end if;
    select coalesce(jsonb_agg(x.row order by x.at desc), '[]'::jsonb), coalesce(max(x.total), 0) into v_rows, v_total from (
      select jsonb_build_object('id', q.id, 'expense_id', q.expense_id, 'expense_number', ex.expense_number, 'supplier', ex.vendor_name_snapshot,
          'balance', ex.balance_amount, 'amount', q.amount, 'reason', q.reason, 'status', q.shown, 'requested_by', ru.full_name, 'requested_at', q.requested_at,
          'decided_by', du.full_name, 'decided_at', q.decided_at, 'decision_note', q.decision_note, 'expires_at', q.expires_at, 'emergency', q.emergency,
          'reviewed_by', vu.full_name, 'reviewed_at', q.reviewed_at, 'review_note', q.review_note, 'used_at', q.used_at,
          'mine', q.requested_by = actor,
          'first_approval', (select jsonb_build_object('by', aa.approver_name, 'at', aa.approved_at) from public.authority_approvals aa
            where aa.company_id = company and aa.source_type = 'payment_release' and aa.source_id = q.id and aa.step = 1 and not aa.completes
            order by aa.approved_at desc limit 1)) "row", q.requested_at at, count(*) over () total
      from (select pr.*, case when pr.status = 'approved' and pr.expires_at <= clock_timestamp() then 'expired' else pr.status end shown
            from public.payment_release_requests pr where pr.company_id = company) q
      join public.expense_ledger ex on ex.id = q.expense_id
      left join public.app_users ru on ru.id = q.requested_by left join public.app_users du on du.id = q.decided_by left join public.app_users vu on vu.id = q.reviewed_by
      where v_status is null or q.shown = v_status or (v_status = 'emergency' and q.emergency and q.reviewed_at is null)
      order by q.requested_at desc offset (v_page - 1) * 10 limit 10) x;
    return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page,
      'rule_configured', exists (select 1 from public.authority_rules where company_id = company and transaction_type = 'payment' and retired_at is null),
      'settings', (select to_jsonb(s) from private.p11_settings(company) s));

  elsif p_command = 'payment.candidates' then
    return coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'expense_number', x.expense_number, 'supplier', x.vendor_name_snapshot, 'description', x.description,
        'balance', x.balance_amount, 'due_date', x.due_date) order by x.due_date nulls last, x.expense_number)
      from (select * from public.expense_ledger where company_id = company and deleted_at is null and approval_status = 'approved' and balance_amount > 0
            order by due_date nulls last, expense_number limit 50) x), '[]'::jsonb);

  elsif p_command = 'payment.request' then
    v_amount := round((p ->> 'amount')::numeric, 2);
    v_reason := btrim(coalesce(p ->> 'reason', ''));
    select * into e from public.expense_ledger where company_id = company and id = (p ->> 'expense_id')::uuid and deleted_at is null for update;
    if e.id is null then raise exception 'Expense not found for this company' using errcode = '42501'; end if;
    if e.approval_status <> 'approved' then raise exception 'Expense % is %; only approved expenses are paid', e.expense_number, e.approval_status using errcode = '23514'; end if;
    if v_amount is null or v_amount <= 0 or v_amount > e.balance_amount then
      raise exception 'Enter an amount above zero and no more than the balance of INR %', to_char(e.balance_amount, 'FM999999999990.00') using errcode = '22023';
    end if;
    if length(v_reason) not between 5 and 300 then raise exception 'Give a reason of 5 to 300 characters' using errcode = '22023'; end if;
    insert into public.payment_release_requests(company_id, expense_id, amount, reason, requested_by) values (company, e.id, v_amount, v_reason, actor) returning * into r;
    insert into public.notifications(company_id, recipient_user_id, notification_type, severity, title, body, related_entity_type, related_entity_id, action_link)
    select company, u.id, 'approval_request', 'warning', left('Payment release: ' || coalesce(e.expense_number, ''), 200),
      left(v_name || ' asks to pay INR ' || to_char(v_amount, 'FM999999999990.00') || ' to ' || coalesce(e.vendor_name_snapshot, 'the supplier') || ': ' || v_reason, 500),
      'payment_release', r.id, '/vendors/payment-releases'
    from public.app_users u where u.company_id = company and u.is_active and u.role = any(v_finance) and u.id <> actor;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (company, actor, 'payment_release.requested', 'payment_release', r.id, jsonb_build_object('expense_id', e.id, 'amount', v_amount));
    return jsonb_build_object('id', r.id, 'status', r.status);

  elsif p_command in ('payment.approve', 'payment.reject', 'payment.cancel', 'payment.review', 'payment.emergency') and p_command <> 'payment.emergency' then
    select * into r from public.payment_release_requests where company_id = company and id = (p ->> 'id')::uuid for update;
    if r.id is null then raise exception 'Payment release not found for this company' using errcode = '42501'; end if;
    v_note := nullif(btrim(coalesce(p ->> 'note', '')), '');
    if p_command = 'payment.cancel' then
      if r.status <> 'requested' then raise exception 'Only a waiting request can be cancelled' using errcode = '23514'; end if;
      if r.requested_by <> actor and v_role not in ('owner', 'admin') then raise exception 'Only the requester, the owner or an admin cancels a request' using errcode = '42501'; end if;
      update public.payment_release_requests set status = 'cancelled', decided_by = actor, decided_at = clock_timestamp(), decision_note = coalesce(v_note, 'Cancelled')
      where id = r.id;
    elsif p_command = 'payment.reject' then
      if r.status <> 'requested' then raise exception 'This request is no longer waiting' using errcode = '23514'; end if;
      if r.requested_by = actor then raise exception 'Nobody decides their own payment release' using errcode = '42501'; end if;
      if v_note is null or length(v_note) not between 3 and 300 then raise exception 'Give the reason for rejecting (3 to 300 characters)' using errcode = '22023'; end if;
      update public.payment_release_requests set status = 'rejected', decided_by = actor, decided_at = clock_timestamp(), decision_note = v_note where id = r.id;
    elsif p_command = 'payment.approve' then
      if r.status <> 'requested' then raise exception 'This request is no longer waiting' using errcode = '23514'; end if;
      if not exists (select 1 from public.authority_rules where company_id = company and transaction_type = 'payment' and retired_at is null) then
        raise exception 'No payment approval rule is published, so payments are recorded without a release' using errcode = '23514';
      end if;
      select coalesce(balance_amount, 0) into v_amount from public.expense_ledger where id = r.expense_id;
      if r.amount > v_amount then raise exception 'The expense balance is now INR %; cancel this request and raise a new one', to_char(v_amount, 'FM999999999990.00') using errcode = '23514'; end if;
      v_done := private.authority_enforce(company, 'payment', 'payment_release', r.id, r.id::text, r.id::text, r.amount, r.requested_by);
      if not v_done then
        insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
        values (company, actor, 'payment_release.first_approval', 'payment_release', r.id, jsonb_build_object('amount', r.amount));
        return jsonb_build_object('id', r.id, 'status', 'requested', 'message', 'First approval recorded. A second, different approver must approve this amount.');
      end if;
      select approval_valid_days into v_days from private.p11_settings(company);
      update public.payment_release_requests set status = 'approved', decided_by = actor, decided_at = clock_timestamp(), decision_note = v_note,
        expires_at = clock_timestamp() + make_interval(days => v_days) where id = r.id;
    elsif p_command = 'payment.review' then
      if not r.emergency or r.reviewed_at is not null then raise exception 'Only an unreviewed emergency release is reviewed' using errcode = '23514'; end if;
      if r.decided_by = actor then raise exception 'A different person reviews an emergency release' using errcode = '42501'; end if;
      if v_note is null or length(v_note) not between 5 and 300 then raise exception 'Record the review (5 to 300 characters)' using errcode = '22023'; end if;
      update public.payment_release_requests set reviewed_by = actor, reviewed_at = clock_timestamp(), review_note = v_note where id = r.id;
    end if;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (company, actor, 'payment_release.' || split_part(p_command, '.', 2), 'payment_release', r.id, jsonb_build_object('note', v_note, 'amount', r.amount));
    return jsonb_build_object('id', r.id, 'status', (select status from public.payment_release_requests where id = r.id));

  elsif p_command = 'payment.emergency' then
    v_amount := round((p ->> 'amount')::numeric, 2);
    v_reason := btrim(coalesce(p ->> 'reason', ''));
    select * into e from public.expense_ledger where company_id = company and id = (p ->> 'expense_id')::uuid and deleted_at is null for update;
    if e.id is null then raise exception 'Expense not found for this company' using errcode = '42501'; end if;
    if e.approval_status <> 'approved' then raise exception 'Expense % is %; only approved expenses are paid', e.expense_number, e.approval_status using errcode = '23514'; end if;
    if v_amount is null or v_amount <= 0 or v_amount > e.balance_amount then
      raise exception 'Enter an amount above zero and no more than the balance of INR %', to_char(e.balance_amount, 'FM999999999990.00') using errcode = '22023';
    end if;
    if length(v_reason) not between 20 and 300 then raise exception 'An emergency release needs a reason of 20 to 300 characters' using errcode = '22023'; end if;
    select approval_valid_days into v_days from private.p11_settings(company);
    insert into public.payment_release_requests(company_id, expense_id, amount, reason, requested_by, status, decided_by, decided_at, decision_note, expires_at, emergency)
    values (company, e.id, v_amount, v_reason, actor, 'approved', actor, clock_timestamp(), 'Emergency release', clock_timestamp() + interval '1 day', true)
    returning * into r;
    insert into public.authority_approvals(company_id, transaction_type, source_type, source_id, source_version, amount, rule_id, step, completes,
      approver_id, approver_name, approver_role, requester_id)
    values (company, 'payment', 'payment_release', r.id, 'emergency', v_amount, null, 1, true, actor, v_name, v_role, actor);
    insert into public.notifications(company_id, recipient_user_id, notification_type, severity, title, body, related_entity_type, related_entity_id, action_link)
    select company, u.id, 'approval_request', 'critical', left('Emergency payment release to review: ' || coalesce(e.expense_number, ''), 200),
      left(v_name || ' released INR ' || to_char(v_amount, 'FM999999999990.00') || ' as an emergency: ' || v_reason, 500), 'payment_release', r.id, '/vendors/payment-releases'
    from public.app_users u where u.company_id = company and u.is_active and u.role = any(v_finance) and u.id <> actor;
    insert into public.audit_logs(company_id, actor_id, action, entity_type, entity_id, metadata_json)
    values (company, actor, 'payment_release.emergency', 'payment_release', r.id, jsonb_build_object('expense_id', e.id, 'amount', v_amount, 'reason', v_reason));
    return jsonb_build_object('id', r.id, 'status', r.status, 'expires_at', r.expires_at);

  elsif p_command = 'metal.register' then
    select coalesce(jsonb_agg(to_jsonb(x) - 'rn' - 'total' order by x.rn), '[]'::jsonb), coalesce(max(x.total), 0) into v_rows, v_total from (
      select m.*, row_number() over (order by m.exposure desc nulls last, m.uncovered_kg desc, m.order_number) rn, count(*) over () total
      from private.p11_metal_register(company) m) x where x.rn > (v_page - 1) * 10 and x.rn <= v_page * 10;
    return jsonb_build_object('rows', v_rows, 'total', v_total, 'page', v_page,
      'totals', (select jsonb_build_object('orders', count(*), 'open_kg', coalesce(sum(open_kg), 0), 'uncovered_fixed_kg', coalesce(sum(uncovered_kg) filter (where basis = 'fixed'), 0),
          'protected_kg', coalesce(sum(protected_kg), 0), 'advance_received', coalesce(sum(advance_received), 0), 'exposure', coalesce(sum(exposure), 0),
          'basis_not_recorded', count(*) filter (where not basis_recorded))
        from private.p11_metal_register(company)),
      'basis', 'Customer acceptance, advance received (the customer''s unapplied on-account money, which is not tied to one order), metal reserved (billets allocated or bought on a purchase order) and price protection (an open metal booking at a fixed rate) are shown separately; none of them is taken to establish another. Exposure = uncovered kg on fixed-price orders x (today''s reference rate - quoted metal rate); a positive figure is contribution at risk.');

  elsif p_command = 'profit.by' then
    v_dim := coalesce(nullif(p ->> 'dimension', ''), 'customer');
    if v_dim not in ('order', 'order_line', 'customer', 'salesperson', 'profile', 'die', 'alloy', 'press', 'route', 'segment', 'customer_type', 'business_unit') then
      raise exception 'Unknown dimension %', v_dim using errcode = '22023';
    end if;
    v_to := coalesce(nullif(p ->> 'to', '')::date, private.business_today());
    v_from := coalesce(nullif(p ->> 'from', '')::date, v_to - 89);
    if v_from > v_to or v_to - v_from > 366 then raise exception 'Choose a period of up to one year' using errcode = '22023'; end if;
    select coalesce(jsonb_agg(to_jsonb(x) - 'rn' - 'total' order by x.rn), '[]'::jsonb), coalesce(max(x.total), 0) into v_rows, v_total from (
      select f.*, row_number() over (order by f.revenue desc nulls last, f.unevidenced_jobs desc, f.label) rn, count(*) over () total
      from private.p11_profit(company, v_dim, v_from, v_to) f) x where x.rn > (v_page - 1) * 10 and x.rn <= v_page * 10;
    return jsonb_build_object('dimension', v_dim, 'from', v_from, 'to', v_to, 'rows', v_rows, 'total', v_total, 'page', v_page,
      'overhead_per_kg', (select overhead_per_kg from private.p11_settings(company)),
      'basis', 'Completed jobs in the period from job costing. Profit counts only jobs with every cost evidenced and revenue invoiced; the rest are listed with what is missing. Contribution = net invoiced revenue (after credit notes) - metal, energy, finishing, packing, freight and other costs + scrap credit. Gross = contribution - conversion and die cost. Net = gross - overhead at the configured rate per good kg, and is not shown until a rate is set. Jobs costed at a standard rather than a recorded rate are counted as estimated.');
  end if;
  raise exception 'Unhandled command %', p_command using errcode = '22023';
end $$;
revoke all on function public.commercial_control_command(text, jsonb) from public, anon;
grant execute on function public.commercial_control_command(text, jsonb) to authenticated;

comment on table public.payment_release_requests is 'Phase 11 §35/§36: maker-checker release before a supplier payment, once a payment rule is published.';
comment on table public.commercial_control_settings is 'Phase 11: approval validity, escalation threshold and overhead rate per good kg.';

commit;
