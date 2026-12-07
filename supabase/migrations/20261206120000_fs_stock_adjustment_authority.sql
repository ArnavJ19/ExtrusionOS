begin;
set local lock_timeout = '5s';

create function private.fs_stock_approval_roles() returns text[]
language sql immutable set search_path = ''
as $$ select array['owner','admin','inventory_manager','factory_manager']::text[] $$;
revoke all on function private.fs_stock_approval_roles() from public, anon, authenticated;

create function private.fs_stock_has_authority(p_company uuid) returns boolean
language sql stable set search_path = ''
as $$
  select exists (select 1 from public.authority_rules
    where company_id = p_company and transaction_type = 'stock_adjustment' and retired_at is null);
$$;
revoke all on function private.fs_stock_has_authority(uuid) from public, anon, authenticated;

create function private.fs_stock_approval_amount(p_quantity numeric, p_rate numeric)
returns numeric language plpgsql immutable set search_path = ''
as $$
declare
  amount numeric := round(p_quantity * p_rate, 2);
begin
  if p_rate > 0 and p_rate < 'Infinity'::numeric and amount < 1000000000000 then
    return amount;
  end if;
  return null;
end;
$$;
revoke all on function private.fs_stock_approval_amount(numeric,numeric) from public, anon, authenticated;

create function private.fs_guard_stock_authority_rate()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if private.fs_stock_has_authority(new.company_id) then
    raise exception 'AP: Stock corrections use the average rate recorded by the inventory ledger.' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function private.fs_guard_stock_authority_rate() from public, anon, authenticated;

create trigger fs_guard_stock_authority_rate_insert
before insert on public.inventory_items for each row
when (current_user in ('authenticated','anon') and new.average_rate <> 0)
execute function private.fs_guard_stock_authority_rate();

create trigger fs_guard_stock_authority_rate_update
before update of average_rate on public.inventory_items for each row
when (current_user in ('authenticated','anon') and old.average_rate is distinct from new.average_rate)
execute function private.fs_guard_stock_authority_rate();

create function private.fs_stock_approval_basis(p_fingerprint text, p_rate numeric)
returns text language sql immutable strict set search_path = ''
as $$ select md5(p_fingerprint || ':' || p_rate::text) $$;
revoke all on function private.fs_stock_approval_basis(text,numeric) from public, anon, authenticated;

create function private.fs_stock_approve(p_request public.stock_adjustment_requests, p_rate numeric, p_seen_basis text)
returns boolean language plpgsql set search_path = ''
as $$
declare
  first_step public.authority_approvals%rowtype;
  amount numeric;
  version text;
  policy jsonb;
begin
  select * into first_step from public.authority_approvals a
  where a.company_id = p_request.company_id and a.transaction_type = 'stock_adjustment'
    and a.source_type = 'stock_adjustment_request' and a.source_id = p_request.id
    and a.step = 1 and not a.completes
  order by a.approved_at desc limit 1;

  if private.fs_stock_has_authority(p_request.company_id) then
    amount := private.fs_stock_approval_amount(p_request.quantity, p_rate);
    if amount is null then
      raise exception 'AP: The correction needs a positive ledger rate and an amount within the ledger limit.';
    end if;
    version := private.fs_stock_approval_basis(p_request.fingerprint,p_rate);
    policy := private.authority_check(p_request.company_id, 'stock_adjustment', amount, auth.uid(), p_request.requested_by);
  end if;
  if first_step.id is not null then
    if first_step.source_version is distinct from version or first_step.rule_id::text is distinct from (policy ->> 'rule_id') then
      raise exception 'AP: The approved rate or rule changed. Refuse this request and submit a fresh correction.';
    end if;
  end if;
  if policy is null then return true; end if;
  if p_seen_basis is distinct from version then
    raise exception 'AP: Review the current ledger value on the stock correction before approving.';
  end if;
  if first_step.approver_id = auth.uid() then return false; end if;
  return private.authority_enforce(p_request.company_id, 'stock_adjustment', 'stock_adjustment_request',
    p_request.id, version, version, amount, p_request.requested_by);
end;
$$;
revoke all on function private.fs_stock_approve(public.stock_adjustment_requests,numeric,text) from public, anon, authenticated;

create or replace function private.post_inventory_adjustment(p_item_id uuid,p_direction text,p_quantity numeric,p_reason text)
returns uuid language plpgsql security definer set search_path = public, private
as $$
declare
  c record;
  threshold numeric;
begin
  select * into c from private.ap_ctx(private.fs_stock_approval_roles());
  perform pg_advisory_xact_lock_shared(hashtextextended(c.company_id::text || ':approval-authority', 0));
  if private.fs_stock_has_authority(c.company_id) then
    raise exception 'AP: Request this correction from the stock movements screen for independent approval.';
  end if;
  select coalesce((select x.threshold from public.stock_adjustment_policies x where x.company_id=c.company_id),0) into threshold;
  if p_quantity>threshold then raise exception 'AP: This correction needs another person. Request it from the stock movements screen.'; end if;
  return private.ap5_inventory_adjustment_unchecked(p_item_id,p_direction,p_quantity,p_reason);
end;
$$;

-- Retain the other inventory and authority commands and their existing grants.
do $migration$
declare
  change record;
  definition text;
  fragment text;
begin
  for change in select * from (values
    ('public.ap_stock(text,jsonb)',
      $old$v_threshold numeric; v_reason text;$old$,
      $new$v_threshold numeric; v_reason text; v_has_authority boolean;$new$),
    ('public.ap_stock(text,jsonb)',
      $old$perform private.ap_keys(p_payload,array['request_id','item_id','direction','quantity','expected_stock','reason']);$old$,
      $new$perform private.ap_keys(p_payload,array['request_id','item_id','direction','quantity','expected_stock','reason']);
    perform pg_advisory_xact_lock_shared(hashtextextended(c.company_id::text || ':approval-authority', 0));
    v_has_authority := private.fs_stock_has_authority(c.company_id);$new$),
    ('public.ap_stock(text,jsonb)',
      $old$if r.quantity<=v_threshold then$old$,
      $new$if v_has_authority then
      if private.fs_stock_approval_amount(r.quantity,it.average_rate) is null then
        raise exception 'AP: The correction needs a positive ledger rate and an amount within the ledger limit.';
      end if;
    elsif r.quantity<=v_threshold then$new$),
    ('public.ap_stock(text,jsonb)',
      $old$perform private.ap_keys(p_payload,array['id','decision','reason']);$old$,
      $new$perform private.ap_keys(p_payload,array['id','decision','reason','approval_basis']);
    perform pg_advisory_xact_lock_shared(hashtextextended(c.company_id::text || ':approval-authority', 0));$new$),
    ('public.ap_stock(text,jsonb)',
      $old$else v_id:=private.ap5_inventory_adjustment_unchecked(it.id,r.direction,r.quantity,r.reason||' / Approved: '||v_reason); r.status:='posted'; end if;$old$,
      $new$elsif not private.fs_stock_approve(r,it.average_rate,p_payload->>'approval_basis') then
      return jsonb_build_object('status','requested','approval_pending',true);
    else
      v_id:=private.ap5_inventory_adjustment_unchecked(it.id,r.direction,r.quantity,r.reason||' / Approved: '||v_reason);
      r.status:='posted';
    end if;$new$),
    ('public.ap_stock(text,jsonb)',
      $old$'item',inv.item_name,'can_decide',a.requested_by<>c.actor_id and c.role=any(array['owner','admin','inventory_manager','factory_manager'])$old$,
      $new$'item',inv.item_name,'can_decide',a.requested_by<>c.actor_id and c.role=any(private.fs_stock_approval_roles()),
        'approval_amount',case when a.status='requested' and v_has_authority then private.fs_stock_approval_amount(a.quantity,inv.average_rate) end,
        'approval_basis',case when a.status='requested' and v_has_authority then private.fs_stock_approval_basis(a.fingerprint,inv.average_rate) end,
        'approval_pending',a.status='requested' and exists (
          select 1 from public.authority_approvals step
          where step.company_id=a.company_id and step.transaction_type='stock_adjustment'
            and step.source_type='stock_adjustment_request' and step.source_id=a.id and step.step=1 and not step.completes
        )$new$),
    ('public.ap_stock(text,jsonb)',
      $old$elsif p_command='requests' then
    perform private.ap_keys(p_payload,array['page','search','sort','show','item_id']);$old$,
      $new$elsif p_command='requests' then
    perform private.ap_keys(p_payload,array['page','search','sort','show','item_id']);
    v_has_authority := c.role=any(private.fs_stock_approval_roles()) and private.fs_stock_has_authority(c.company_id);$new$),
    ('public.fs_authority(text,jsonb)',
      $old$array['quote','low_margin_quote','expense','purchase_order','credit_limit_override','write_off']$old$,
      $new$array['quote','low_margin_quote','expense','purchase_order','credit_limit_override','write_off','stock_adjustment']$new$),
    ('public.fs_authority(text,jsonb)',
      $old$when v_type in ('purchase_order','credit_limit_override','write_off') then private.olo_finance_roles() else v_inbox end$old$,
      $new$when v_type in ('purchase_order','credit_limit_override','write_off') then private.olo_finance_roles()
      when v_type = 'stock_adjustment' then private.fs_stock_approval_roles() else v_inbox end$new$),
    ('public.fs_authority(text,jsonb)',
      $old$if v_type in ('purchase_order','credit_limit_override','write_off') then$old$,
      $new$if v_type in ('purchase_order','credit_limit_override','write_off','stock_adjustment') then$new$),
    ('public.fs_authority(text,jsonb)',
      $old$if (v_types is null or v_types && v_enforced)$old$,
      $new$if (v_types is null or 'stock_adjustment' = any(v_types))
      and not exists (select 1 from public.app_users where id = v_to and company_id = c.company_id and role = any(private.fs_stock_approval_roles())) then
      raise exception 'AP: Stock adjustment delegation requires a stand-in with access to stock corrections.';
    end if;
    if (v_types is null or v_types && array_remove(v_enforced,'stock_adjustment'))$new$),
    ('public.fs_authority(text,jsonb)',
      $old$coalesce(q.quote_number, e.expense_number, p.po_number, o.order_number, writeoff_invoice.invoice_number)$old$,
      $new$coalesce(q.quote_number, e.expense_number, p.po_number, o.order_number, writeoff_invoice.invoice_number, adjusted_item.item_code)$new$),
    ('public.fs_authority(text,jsonb)',
      $old$left join public.app_users ru on ru.id = a.requester_id$old$,
      $new$left join public.stock_adjustment_requests adjustment on a.source_type = 'stock_adjustment_request' and (adjustment.company_id,adjustment.id) = (a.company_id,a.source_id)
        left join public.inventory_items adjusted_item on (adjusted_item.company_id,adjusted_item.id) = (adjustment.company_id,adjustment.item_id)
        left join public.app_users ru on ru.id = a.requester_id$new$)
  ) edits(signature, old_code, new_code)
  loop
    definition := replace(pg_get_functiondef(change.signature::regprocedure), chr(13), '');
    fragment := replace(change.old_code, chr(13), '');
    if array_length(string_to_array(definition, fragment), 1) is distinct from 2 then
      raise exception 'Unexpected stock adjustment authority definition for % at %', change.signature, left(fragment, 65);
    end if;
    execute replace(definition, fragment, replace(change.new_code, chr(13), ''));
  end loop;
end
$migration$;

commit;
