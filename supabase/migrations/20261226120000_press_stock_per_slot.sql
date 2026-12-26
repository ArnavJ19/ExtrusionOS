begin;
set local lock_timeout='5s';

-- Work already scheduled must use up billets of the size its own press takes. When one order's jobs sit on presses of
-- different sizes, both were counted against a single size, so the other size could be promised twice. Weekly material
-- planning asked the same order-level question and had the same fault.
do $migration$
declare
  edits constant jsonb:=jsonb_build_array(
    jsonb_build_array('private.fs_press_uncommitted_billet(uuid,text,numeric,uuid)',
      $a$private.fs_press_billet_spec(p_company,j.profile_id,j.die_id,j.order_id)$a$,
      $a$private.fs_press_billet_spec(p_company,j.profile_id,j.die_id,j.order_id,s.machine_id)$a$),
    jsonb_build_array('private.fs4_mrp_demand(uuid)',
      $a$private.fs_press_billet_spec(p_company,j.profile_id,j.die_id,j.order_id) b$a$,
      $a$private.fs_press_billet_spec(p_company,j.profile_id,j.die_id,j.order_id,
    (select ps.machine_id from public.production_plan_slots ps where ps.company_id = p_company and ps.production_job_id = j.id
      and ps.status in ('scheduled','released') order by ps.planned_start_at, ps.id limit 1)) b$a$));
  e jsonb; body text; found_count integer;
begin
  for e in select value from jsonb_array_elements(edits) loop
    body:=replace(pg_get_functiondef((e->>0)::regprocedure),E'\r','');
    found_count:=(length(body)-length(replace(body,e->>1,'')))/length(e->>1);
    if found_count<>1 then raise exception 'Unexpected version of %: % matches',e->>0,found_count; end if;
    execute replace(body,e->>1,e->>2);
  end loop;
end;
$migration$;
commit;
