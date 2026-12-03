begin;
set local lock_timeout='5s';

-- Move the relation itself so its rows, keys, triggers and audit table name survive.
alter table public.billet_batches set schema private;
drop policy "billet_batches role insert" on private.billet_batches;
drop policy "billet_batches role update" on private.billet_batches;
revoke all on private.billet_batches from public,anon,authenticated,service_role;
grant select on private.billet_batches to authenticated,service_role;

-- The existing read shape still uses the original tenant policy. The CTE makes the view read-only.
create view public.billet_batches with (security_invoker=true,security_barrier=true) as
with history as (select * from private.billet_batches)
select * from history;
revoke all on public.billet_batches from public,anon,authenticated,service_role;
grant select on public.billet_batches to authenticated,service_role;

-- These guarded commands still lock or correct original historical evidence.
do $patch$
declare item record; definition text;
begin
  for item in select * from (values
    ('public.reconcile_receipt_billet_identity(uuid,uuid,numeric,text,text)'::regprocedure),
    ('private.reconcile_billet_lot_identity(uuid,uuid,uuid,text)'::regprocedure),
    ('public.ap_cutover(text,jsonb)'::regprocedure)
  ) as commands(target) loop
    definition:=pg_get_functiondef(item.target);
    if strpos(definition,'public.billet_batches')=0 then
      raise exception 'Missing historical billet relation in %',item.target;
    end if;
    definition:=replace(definition,'public.billet_batches','private.billet_batches');
    if item.target='public.ap_cutover(text,jsonb)'::regprocedure then
      if strpos(definition,$old$(('public.' || v_table)::regclass, v_ids)$old$)=0 then
        raise exception 'Missing historical opening reference guard';
      end if;
      definition:=replace(definition,$old$(('public.' || v_table)::regclass, v_ids)$old$,
        $new$(case when v_table='billet_batches' then 'private.billet_batches'::regclass
          else ('public.' || v_table)::regclass end, v_ids)$new$);
    end if;
    execute definition;
  end loop;
end $patch$;

commit;
