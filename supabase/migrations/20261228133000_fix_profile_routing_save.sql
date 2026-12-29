begin;
set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Saving a profile's routing steps always failed: PostgreSQL does not accept WITH ORDINALITY next to a column
-- definition list (42601). The list moves inside ROWS FROM(), which gives the same columns and the same step order.
-- Permissions, checks, signature and saved values stay the same.
do $fix$
declare
  v_target constant text := 'private.replace_profile_routing_atomic(uuid,jsonb)';
  v_old constant text := $a$from jsonb_to_recordset(p_steps) with ordinality as step(
    stage_name text,
    is_required boolean,
    department text,
    estimated_duration_hours numeric,
    notes text,
    ordinality bigint
  );$a$;
  v_new constant text := $a$from rows from (jsonb_to_recordset(p_steps) as (
    stage_name text,
    is_required boolean,
    department text,
    estimated_duration_hours numeric,
    notes text
  )) with ordinality as step(stage_name, is_required, department, estimated_duration_hours, notes, ordinality);$a$;
  v_oid oid := to_regprocedure(v_target);
  v_def text;
begin
  if v_oid is null then raise exception 'Function % was not found', v_target; end if;
  v_def := replace(pg_get_functiondef(v_oid), E'\r\n', E'\n');
  if position(v_new in v_def) > 0 then return; end if; -- already corrected
  -- The hosted database already has a version that numbers the steps with jsonb_array_elements (20261224112000).
  if position('from jsonb_array_elements(p_steps) with ordinality' in v_def) > 0 and position('with ordinality as step(' in v_def) = 0 then return; end if;
  if position(v_old in v_def) = 0 then raise exception 'Expected query was not found in %', v_target; end if;
  execute replace(v_def, v_old, v_new);
end
$fix$;
commit;
