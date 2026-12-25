-- What a person may read in a stored paper.
-- A paper is made once for everybody, with all figures of its record. Its reader gets the figures that the record itself would show to him or her:
-- a packing slip is for the store, but the rates, totals and payments of its bill are not. The stored copy and its seal do not change.
begin;
set local lock_timeout = '10s';
set local search_path = public, private;

-- One rule for the money of a document, for the document itself and for every paper made from it.
create function private.trade_sees_money(c private.trade_ctx, p_type text, p_site uuid) returns boolean language sql stable security definer set search_path = public, private as $$
  select case when p_type in ('purchase_order', 'receipt', 'supplier_return') then private.trade_can(c, 'cost', p_site) or private.trade_can(c, 'procure', p_site) or private.trade_can(c, 'finance_view', p_site)
    else private.trade_can(c, 'sell', p_site) or private.trade_can(c, 'quote', p_site) or private.trade_can(c, 'finance_view', p_site) end $$;

create function private.trade_paper_shown(c private.trade_ctx, w public.trade_papers) returns jsonb language plpgsql stable security definer set search_path = public, private as $$
declare r jsonb := w.snapshot -> 'record'; v_cost boolean := private.trade_can(c, 'cost', w.site_id); v_money boolean; v_keep boolean;
begin
  if w.source = 'move' and not v_cost then return jsonb_set(w.snapshot, '{record}', r - 'move_value'); end if;
  if w.source <> 'doc' then return w.snapshot; end if;
  v_money := private.trade_sees_money(c, r ->> 'doc_type', w.site_id); select keep_cost into v_keep from private.trade_forms where form = w.form;
  -- A form that is about cost (a debit note, a comparison of quotations) has its own rights and keeps it.
  if not v_cost and not coalesce(v_keep, false) then r := (r - array['cost_total', 'cost_complete']) #- '{data,quotes}' #- '{data,loss_value}' #- '{data,gain_value}'; end if;
  if not v_money then r := r - array['subtotal', 'discount_total', 'charges_total', 'taxable', 'cgst', 'sgst', 'igst', 'round_off', 'grand_total', 'paid_total', 'credited_total', 'due_amount'] || '{"payments": []}'::jsonb; end if;
  if not v_money and not v_cost and jsonb_typeof(r -> 'approvals') = 'array' then r := jsonb_set(r, '{approvals}', (select coalesce(jsonb_agg(x || '{"detail": {}}'::jsonb order by n), '[]'::jsonb) from jsonb_array_elements(r -> 'approvals') with ordinality z(x, n))); end if;
  if not v_money and jsonb_typeof(r -> 'lines') = 'array' then r := jsonb_set(r, '{lines}', (select coalesce(jsonb_agg(x - array['rate', 'gross_amount', 'discount_amount', 'taxable', 'tax', 'line_total'] order by n), '[]'::jsonb) from jsonb_array_elements(r -> 'lines') with ordinality z(x, n))); end if;
  return jsonb_set(w.snapshot, '{record}', r || jsonb_build_object('show_money', v_money, 'show_cost', v_cost));
end $$;

do $$ declare v_def text; v_hits integer; x text[]; begin
  foreach x slice 1 in array array[
    ['private.trade_doc_json', $p$v_money := case when v_buy then v_cost or private.trade_can(c, 'procure', d.site_id) or private.trade_can(c, 'finance_view', d.site_id) else private.trade_can(c, 'sell', d.site_id) or private.trade_can(c, 'quote', d.site_id) or private.trade_can(c, 'finance_view', d.site_id) end;$p$, $p$v_money := private.trade_sees_money(c, d.doc_type, d.site_id);$p$],
    ['private.trade_doc_json', $p$ v_buy boolean := d.doc_type in ('purchase_order', 'receipt', 'supplier_return');$p$, ''],
    ['private.trade_read_papers', $p$return to_jsonb(w) - array['company_id'] || jsonb_build_object('title', f.title,$p$, $p$return to_jsonb(w) - array['company_id'] || jsonb_build_object('snapshot', private.trade_paper_shown(c, w), 'title', f.title,$p$]
  ] loop
    select replace(pg_get_functiondef(p.oid), chr(13), '') into strict v_def from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname || '.' || p.proname = x[1];
    v_hits := (length(v_def) - length(replace(v_def, x[2], ''))) / length(x[2]);
    if v_hits <> 1 then raise exception 'The function % is not the expected one (%): %', x[1], v_hits, left(x[2], 80); end if;
    execute replace(v_def, x[2], x[3]);
  end loop; end $$;

revoke all on function private.trade_sees_money(private.trade_ctx, text, uuid), private.trade_paper_shown(private.trade_ctx, public.trade_papers) from public, anon, authenticated, service_role;
commit;
