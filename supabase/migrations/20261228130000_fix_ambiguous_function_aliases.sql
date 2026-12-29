begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Three list commands used a table alias with the same name as a PL/pgSQL record variable, so PostgreSQL refused
-- them with "column reference is ambiguous" (42702) and their screens could not load:
--   ap_reprice runs                Quotation reprice history
--   fs_ap_reorder_core requisitions     Inventory > Reorder points, purchase requisitions
--   connected return sources.list  Dispatch returns, packed bundles to return
-- The fourth, ap_billet_length presses, was corrected by 20261226110000_press_limits_read.
-- Only the alias inside each query changes. Commands, filters, results, permissions and data stay the same.
do $fix$
declare
  v_fix record; v_oid oid; v_def text; v_new text;
begin
  for v_fix in
    select * from (values
      ('public.ap_reprice(text,jsonb)',
       $a$select r.id, r.rate_day, r.quote_count, r.line_count, r.old_total, r.new_total, r.source, r.applied_at, u.full_name applied_by, row_number() over (order by r.applied_at desc, r.id) k$a$,
       $a$select run_row.id, run_row.rate_day, run_row.quote_count, run_row.line_count, run_row.old_total, run_row.new_total, run_row.source, run_row.applied_at, u.full_name applied_by, row_number() over (order by run_row.applied_at desc, run_row.id) k$a$),
      ('public.ap_reprice(text,jsonb)',
       $a$from public.quote_reprice_runs r left join public.app_users u on u.id = r.applied_by where r.company_id = c.company_id) x$a$,
       $a$from public.quote_reprice_runs run_row left join public.app_users u on u.id = run_row.applied_by where run_row.company_id = c.company_id) x$a$),
      ('private.fs_ap_reorder_core(text,jsonb)',
       $a$select r.id, r.source_table, r.source_id, r.item_label, r.unit, r.quantity, r.need_by, r.status, r.reference, r.status_note, r.created_at, u.full_name created_by_name,$a$,
       $a$select req.id, req.source_table, req.source_id, req.item_label, req.unit, req.quantity, req.need_by, req.status, req.reference, req.status_note, req.created_at, u.full_name created_by_name,$a$),
      ('private.fs_ap_reorder_core(text,jsonb)',
       $a$row_number() over (order by r.status = 'open' desc, r.need_by nulls last, r.created_at desc, r.id) k$a$,
       $a$row_number() over (order by req.status = 'open' desc, req.need_by nulls last, req.created_at desc, req.id) k$a$),
      ('private.fs_ap_reorder_core(text,jsonb)',
       $a$from public.purchase_requisitions r left join public.app_users u on u.id = r.created_by$a$,
       $a$from public.purchase_requisitions req left join public.app_users u on u.id = req.created_by$a$),
      ('private.fs_ap_reorder_core(text,jsonb)',
       $a$where r.company_id = c.company_id and (coalesce(p_payload ->> 'status', 'open') = 'all' or r.status = coalesce(p_payload ->> 'status', 'open'))) x$a$,
       $a$where req.company_id = c.company_id and (coalesce(p_payload ->> 'status', 'open') = 'all' or req.status = coalesce(p_payload ->> 'status', 'open'))) x$a$),
      ('private.fs_stock_inner_connected_return_command(text,jsonb)',
       $a$from(select p.id,p.bundle_number,p.net_weight_kg,p.number_of_pieces,p.order_item_id,$a$,
       $a$from(select packed.id,packed.bundle_number,packed.net_weight_kg,packed.number_of_pieces,packed.order_item_id,$a$),
      ('private.fs_stock_inner_connected_return_command(text,jsonb)', $a$packing_list_item_id=p.id),0) received_kg from public.packing_list_items p where p.company_id=c and p.dispatch_id=(p_payload->>'dispatch_id')::uuid order by p.id$a$,
       $a$packing_list_item_id=packed.id),0) received_kg from public.packing_list_items packed where packed.company_id=c and packed.dispatch_id=(p_payload->>'dispatch_id')::uuid order by packed.id$a$)
    ) f(target, old_text, new_text)
  loop
    v_oid := to_regprocedure(v_fix.target);
    if v_oid is null then raise exception 'Function % was not found', v_fix.target; end if;
    v_def := replace(pg_get_functiondef(v_oid), E'\r\n', E'\n');
    v_new := replace(v_def, v_fix.old_text, v_fix.new_text);
    if v_new = v_def then
      if position(v_fix.new_text in v_def) = 0 then raise exception 'Expected query was not found in %', v_fix.target; end if;
      continue; -- already corrected
    end if;
    execute v_new;
  end loop;
end
$fix$;
commit;
