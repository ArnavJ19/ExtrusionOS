-- FS-136. Keep the revision-aware conversion and the canonical receipt RPC.
begin;
set local lock_timeout = '5s';

do $rpc$
declare
  legacy regprocedure := to_regprocedure('public.submit_dealer_receipt_atomic_legacy(uuid,uuid,uuid,text,jsonb,text,text,text)');
  current_receipt regprocedure := 'public.submit_dealer_receipt_atomic(uuid,uuid,uuid,text,jsonb,text,text,text)'::regprocedure;
  definition text;
begin
  perform 'public.create_order_from_quote_with_dealer_workflow_atomic(uuid,text,date,date,text,numeric,text,text,text,integer,timestamptz)'::regprocedure;
  if legacy is not null then
    if to_regprocedure('private.post_dealer_receipt(uuid,uuid,uuid,text,jsonb,text,text,text)') is not null then
      raise exception 'Both legacy receipt implementations exist. Compare them before continuing.';
    end if;
    alter function public.submit_dealer_receipt_atomic_legacy(uuid,uuid,uuid,text,jsonb,text,text,text) set schema private;
    alter function private.submit_dealer_receipt_atomic_legacy(uuid,uuid,uuid,text,jsonb,text,text,text) rename to post_dealer_receipt;
  end if;
  definition := pg_get_functiondef(current_receipt);
  if strpos(definition,'public.submit_dealer_receipt_atomic_legacy(') > 0 then
    perform 'private.post_dealer_receipt(uuid,uuid,uuid,text,jsonb,text,text,text)'::regprocedure;
    execute replace(definition,'public.submit_dealer_receipt_atomic_legacy(','private.post_dealer_receipt(');
  end if;
  if to_regprocedure('private.post_dealer_receipt(uuid,uuid,uuid,text,jsonb,text,text,text)') is not null then
    revoke all on function private.post_dealer_receipt(uuid,uuid,uuid,text,jsonb,text,text,text) from public, anon, authenticated;
  end if;
end
$rpc$;

drop function if exists public.create_order_from_quote_with_dealer_workflow_atomic(uuid,text,date,date,text,numeric,text);
drop function if exists public.create_order_from_quote_with_dealer_workflow_atomic(uuid,text,date,date,text,numeric,text,text,text);
notify pgrst, 'reload schema';

commit;
