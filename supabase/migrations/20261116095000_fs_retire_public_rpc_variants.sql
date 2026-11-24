-- FS-136. Retire unused public variants without deleting receipt posting logic.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

drop function public.create_order_from_quote_with_dealer_workflow_atomic(uuid,text,date,date,text,numeric,text);
drop function public.create_order_from_quote_with_dealer_workflow_atomic(uuid,text,date,date,text,numeric,text,text,text);

-- The canonical receipt command still calls this implementation. Keep its body
-- and privileges intact, but give it a private, purposeful name.
alter function public.submit_dealer_receipt_atomic_legacy(uuid,uuid,uuid,text,jsonb,text,text,text) set schema private;
alter function private.submit_dealer_receipt_atomic_legacy(uuid,uuid,uuid,text,jsonb,text,text,text) rename to post_dealer_receipt;
revoke all on function private.post_dealer_receipt(uuid,uuid,uuid,text,jsonb,text,text,text) from public,anon,authenticated;

do $$ declare definition text; begin
  definition := pg_get_functiondef('public.submit_dealer_receipt_atomic(uuid,uuid,uuid,text,jsonb,text,text,text)'::regprocedure);
  if position('public.submit_dealer_receipt_atomic_legacy(' in definition)=0 then
    raise exception 'Receipt command changed; review its implementation before retiring the legacy name';
  end if;
  execute replace(definition,'public.submit_dealer_receipt_atomic_legacy(','private.post_dealer_receipt(');
end $$;

commit;
