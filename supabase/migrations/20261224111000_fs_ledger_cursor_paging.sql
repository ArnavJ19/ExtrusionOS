-- FS-44: stock movement lists open any page at the same speed. The old lists counted every movement and skipped over all
-- earlier pages; this one continues from the last row shown. The old functions stay for the app version already deployed.
begin;
set local lock_timeout = '10s';

create index fs_stock_movement_newest_idx on public.stock_movements (company_id, account_id, occurred_on desc, recorded_at desc, id desc);
-- The new index starts with the same columns, so the older one only slowed every stock posting.
drop index if exists public.fs_stock_movement_account_idx;

create function public.get_stock_moves_page(p_kind text, p_id uuid, p_after text default null) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog as $$
declare c record; v_account uuid; v_head jsonb; v_rows jsonb; v_after jsonb; v_on date; v_at timestamptz; v_last uuid;
begin
  select * into c from private.ap_ctx(array['owner','admin','inventory_manager','factory_manager','production_manager','accounts']);
  if p_id is null or p_kind is null or p_kind not in ('item','account') then raise exception 'Choose a stock account' using errcode = '22023'; end if;
  if p_after is not null then
    begin
      v_after := convert_from(decode(p_after, 'base64'), 'UTF8')::jsonb;
      v_on := (v_after ->> 0)::date; v_at := (v_after ->> 1)::timestamptz; v_last := (v_after ->> 2)::uuid;
    exception when others then v_last := null;
    end;
    if v_on is null or v_at is null or v_last is null then raise exception 'This page link is not valid. Open the newest movements.' using errcode = '22023'; end if;
  end if;

  if p_kind = 'item' then
    select jsonb_build_object('item_code', i.item_code, 'item_name', i.item_name) into v_head from public.inventory_items i where i.company_id = c.company_id and i.id = p_id;
    if v_head is null then return null; end if;
    select a.id into v_account from public.stock_ledger_accounts a where a.company_id = c.company_id and a.inventory_item_id = p_id;
    v_head := v_head || jsonb_build_object('account_captured', v_account is not null);
  else
    select to_jsonb(r) - 'company_id' into v_head from private.fs_stock_reconciliation r where r.company_id = c.company_id and r.id = p_id;
    if v_head is null then return null; end if;
    v_account := p_id;
    v_head := jsonb_build_object('account', v_head, 'opening_evidence', (select jsonb_build_object('counted_quantity', o.counted_quantity, 'evidence', o.evidence, 'reviewed_at', o.reviewed_at)
      from private.stock_opening_reviews o where o.company_id = c.company_id and o.account_id = p_id));
  end if;

  -- Eleven rows are read to know whether another page follows; ten are returned.
  select coalesce(jsonb_agg(to_jsonb(x) order by x.occurred_on desc, x.recorded_at desc, x.id desc), '[]'::jsonb) into v_rows from (
    select m.id, m.quantity, m.pieces, m.unit, m.movement_type, m.custody, m.owner_type, m.location_label, m.source_type, m.source_id, m.source_movement_id, m.note,
      m.occurred_on, m.recorded_at, u.full_name actor
    from public.stock_movements m left join public.app_users u on u.company_id = m.company_id and u.id = m.actor_id
    where m.company_id = c.company_id and m.account_id = v_account and (v_last is null or (m.occurred_on, m.recorded_at, m.id) < (v_on, v_at, v_last))
    order by m.occurred_on desc, m.recorded_at desc, m.id desc limit 11
  ) x;
  return v_head || jsonb_build_object('rows', (select coalesce(jsonb_agg(r order by n), '[]'::jsonb) from jsonb_array_elements(v_rows) with ordinality q(r, n) where n <= 10),
    'next', case when jsonb_array_length(v_rows) > 10 then translate(encode(convert_to(jsonb_build_array(v_rows -> 9 -> 'occurred_on', v_rows -> 9 -> 'recorded_at', v_rows -> 9 -> 'id')::text, 'UTF8'), 'base64'), E'\n', '') end);
end;
$$;
revoke all on function public.get_stock_moves_page(text, uuid, text) from public, anon, authenticated;
grant execute on function public.get_stock_moves_page(text, uuid, text) to authenticated;
commit;
