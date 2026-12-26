-- FS-102. The largest command and list functions become thin entry points: one private function per command.
--
-- Nothing is rewritten by hand. Each function's top level is a list of "if <command> ... elsif ..." steps. For one
-- command, the steps that can never run are dropped and everything else is kept in order, including the sign-in and
-- role checks, so a command does exactly what it did before. Splitting the installed text also keeps every earlier fix.
begin;

-- The command a condition tests, as a value, or null when the condition also depends on something else.
create function pg_temp.fs_known(p_condition text, p_key text, p_command text) returns boolean language plpgsql as $$
declare v_rest text; v_result boolean;
begin
  v_rest := regexp_replace(p_condition, '''(?:[^'']|'''')*''', ' ', 'g');
  if v_rest !~ ('\m' || p_key || '\M') then return null; end if;
  v_rest := regexp_replace(v_rest, '\m(' || p_key || '|in|like|or|and|not)\M', ' ', 'gi');
  if v_rest !~ '^[\s=<>(),]*$' then return null; end if;
  -- An unlisted command: equality tests are false, a prefix test cannot be decided here.
  if p_command is null and p_condition ~* '\m(like|not)\M|<>' then return null; end if;
  execute 'select ' || regexp_replace(p_condition, '\m' || p_key || '\M', quote_literal(coalesce(p_command, '~ another command ~')), 'g') into v_result;
  return v_result;
end
$$;

-- The function text for one command (or, with null, for every command that has no function of its own).
create function pg_temp.fs_for_command(p_lines text[], p_key text, p_command text) returns text language plpgsql as $$
declare
  v_begin integer; i integer; n integer := cardinality(p_lines); v_line text; v_head text; v_condition text; v_rest text;
  v_out text[]; v_known boolean; v_decided boolean; v_open boolean; v_keep boolean; v_in_chain boolean := false;
begin
  for i in 1..n loop if p_lines[i] = 'begin' then v_begin := i; exit; end if; end loop;
  if v_begin is null then raise exception 'No main block'; end if;
  v_out := p_lines[1:v_begin];
  i := v_begin + 1;
  while i <= n loop
    v_line := p_lines[i];
    -- A step that opens and closes on its own line is an ordinary statement.
    v_rest := regexp_replace(v_line, '''(?:[^'']|'''')*''', '', 'g');
    if v_line ~ '^  (if|elsif) ' and not (v_line ~ '^  if '
      and (select count(*) from regexp_matches(v_rest, '\mend if\M', 'g')) = (select count(*) from regexp_matches(v_rest, '\mif\M', 'g')) - (select count(*) from regexp_matches(v_rest, '\mend if\M', 'g'))) then
      if v_line ~ '^  if ' then
        if v_in_chain then raise exception 'Unexpected nested step: %', left(v_line, 80); end if;
        v_in_chain := true; v_decided := false; v_open := false;
      elsif not v_in_chain then raise exception 'Unexpected step: %', left(v_line, 80); end if;
      v_head := v_line;
      while regexp_replace(v_head, '''(?:[^'']|'''')*''', '', 'g') !~ '\mthen\M' loop
        i := i + 1; if i > n then raise exception 'Unfinished step'; end if;
        v_head := v_head || E'\n' || p_lines[i];
      end loop;
      -- The first "then" that is outside quotes ends the condition.
      v_condition := substring(v_head from '^  (?:if|elsif) ((?:''(?:[^'']|'''')*''|(?!\mthen\M)[^''])*)\mthen\M');
      if v_condition is null then raise exception 'Unreadable step: %', left(v_head, 80); end if;
      v_rest := substr(v_head, length(regexp_replace(v_head, '^(  (?:if|elsif) ).*$', '\1')) + 1);
      v_rest := substr(v_head, strpos(v_head, v_condition) + length(v_condition) + 4);
      v_known := case when v_decided then false else pg_temp.fs_known(v_condition, p_key, p_command) end;
      if v_known is false then v_keep := false;
      elsif v_known then
        v_keep := true; v_decided := true;
        if v_open then v_out := v_out || ('  else' || v_rest); else v_out := v_out || ('   ' || v_rest); end if;
      else
        v_keep := true;
        v_out := v_out || ('  ' || case when v_open then 'elsif ' else 'if ' end || v_condition || 'then' || v_rest);
        v_open := true;
      end if;
    elsif v_line ~ '^  else\M' then
      if not v_in_chain then raise exception 'Unexpected else'; end if;
      v_keep := not v_decided; v_decided := true;
      if v_keep then v_out := v_out || case when v_open then v_line else '   ' || substr(v_line, 7) end; end if;
    elsif v_line ~ '^  end if;\s*(--.*)?$' then
      if not v_in_chain then raise exception 'Unexpected end of step'; end if;
      if v_open then v_out := v_out || v_line; end if;
      v_in_chain := false;
    elsif v_in_chain then
      if v_keep then v_out := v_out || v_line; end if;
    else
      v_out := v_out || v_line;
    end if;
    i := i + 1;
  end loop;
  if v_in_chain then raise exception 'Unfinished step list'; end if;
  return array_to_string(v_out, E'\n');
end
$$;

create function pg_temp.fs_split(p_function regprocedure, p_key text, p_key_expression text) returns integer language plpgsql as $$
declare
  f pg_proc; v_lines text[]; v_text text; v_commands text[] := '{}'; v_command text; v_name text; v_definition text; v_dispatch text := ''; v_rest text;
  v_arguments text; v_types text; v_body text; v_count integer := 0; v_step text;
begin
  select * into strict f from pg_proc where oid = p_function;
  if f.proretset and not f.prosecdef or f.prolang <> (select oid from pg_language where lanname = 'plpgsql') then raise exception 'Unsupported function %', p_function; end if;
  v_text := replace(f.prosrc, E'\r', '');
  v_lines := string_to_array(v_text, E'\n');
  select string_agg(n, ', ' order by o) into v_arguments
    from unnest(f.proargnames) with ordinality a(n, o) where f.proargmodes is null or f.proargmodes[o] in ('i','b');
  select string_agg(format_type(t, null), ',' order by o) into v_types from unnest(f.proargtypes::oid[]) with ordinality a(t, o);
  -- Commands named at the top level only.
  for v_step in select l from unnest(v_lines) l where l ~ '^  (if|elsif) ' loop
    v_commands := v_commands || array(select m[1] from regexp_matches(v_step, '\m' || p_key || '\s*=\s*''([a-z][a-z0-9_.]*)''', 'g') m)
      || array(select x[1] from regexp_matches(v_step, '\m' || p_key || '\s+in\s*\(([^)]*)\)', 'g') g, regexp_matches(g[1], '''([a-z][a-z0-9_.]*)''', 'g') x);
  end loop;
  select array_agg(distinct c order by c) into v_commands from unnest(v_commands) c;
  if cardinality(v_commands) < 4 then raise exception 'Too few commands in %', p_function; end if;
  foreach v_command in array v_commands || array[null::text] loop
    v_name := left(f.proname, 63 - 2 - length(replace(coalesce(v_command, 'other'), '.', '_'))) || '__' || replace(coalesce(v_command, 'other'), '.', '_');
    if to_regprocedure(format('private.%I(%s)', v_name, v_types)) is not null then raise exception 'Name % is taken', v_name; end if;
    v_body := pg_temp.fs_for_command(v_lines, p_key, v_command);
    v_definition := replace(pg_get_functiondef(p_function), E'\r', '');
    if strpos(v_definition, v_text) = 0 then raise exception 'Function text differs from its definition: %', p_function; end if;
    v_definition := replace(v_definition, v_text, v_body);
    v_definition := regexp_replace(v_definition, '^CREATE OR REPLACE FUNCTION \S+?\(', format('CREATE FUNCTION private.%I(', v_name));
    execute v_definition;
    execute format('revoke all on function private.%I(%s) from public, anon, authenticated, service_role', v_name, v_types);
    v_rest := case when f.proretset then format('return query select * from private.%I(%s); return;', v_name, v_arguments)
      else format('return private.%I(%s);', v_name, v_arguments) end;
    v_dispatch := v_dispatch || case when v_command is null then '    else ' else format('    when %L then ', v_command) end || v_rest || E'\n';
    v_count := v_count + 1;
  end loop;
  execute replace(replace(pg_get_functiondef(p_function), E'\r', ''), v_text,
    format(E'\n-- FS-102: each command has its own private function, named after it.\nbegin\n  case %s\n%s  end case;\nend;\n', p_key_expression, v_dispatch));
  return v_count;
end
$$;

do $split$
declare r record; v_function regprocedure; v_total integer := 0;
begin
  for r in select * from (values
    ('public','ap_floor','p_command','p_command'), ('public','ap_scrap_receipt','p_command','p_command'),
    ('public','fs_comms','p_command','p_command'), ('public','ap_dispatch','p_command','p_command'),
    ('public','customer_complaint_command','p_command','p_command'), ('public','packaging_flow_command','p_command','p_command'),
    ('private','olo_command_b1','p_command','p_command'), ('public','ap_press','p_command','p_command'),
    ('private','olo_containment_command_b2','p_command','p_command'), ('public','fs_costing','p_command','p_command'),
    ('public','guided_sop_command','p_command','p_command'), ('public','fs_comms_worker','p_command','p_command'),
    ('public','operator_workflow_command','p_command','p_command'),
    ('private','fs_stock_inner_specialist_apply','a','p_mutation ->> ''action'''), ('private','fs_stock_inner_assurance_apply','a','p_mutation ->> ''action'''),
    ('private','fs_stock_inner_lifecycle_apply','a','p_mutation ->> ''action'''), ('private','execution_apply','a','p_mutation ->> ''action'''),
    ('private','coordination_apply','a','p_mutation ->> ''action'''), ('private','commercial_apply','a','p_mutation ->> ''action'''),
    ('private','improvement_context','a','p_mutation ->> ''action'''), ('private','control_context','a','p_mutation ->> ''action'''),
    ('private','specialist_rows','p_view','p_view'), ('private','assurance_rows','p_view','p_view'),
    ('private','execution_rows','p_view','p_view'), ('private','commercial_rows','p_view','p_view'), ('private','lifecycle_rows','p_view','p_view')
  ) v(space, name, key, expression) loop
    select oid::regprocedure into strict v_function from pg_proc where proname = r.name and pronamespace = r.space::regnamespace;
    -- "a" must be the action and nothing else, or the entry point would choose by a different value.
    if r.key = 'a' and (select prosrc from pg_proc where oid = v_function) !~ '\ma text\s*:=\s*p_mutation\s*->>\s*''action''' then
      raise exception 'Review how % reads its action', v_function; end if;
    begin
      v_total := v_total + pg_temp.fs_split(v_function, r.key, r.expression);
    exception when others then raise exception 'FS-102: % could not be split: %', r.name, sqlerrm; end;
  end loop;
  raise notice 'FS-102: % handlers', v_total;
end
$split$;

-- The exception scan is a list of independent checks; each becomes a function named after what it looks for.
do $scan$
declare
  v_function constant regprocedure := 'private.olo_exception_scan(uuid,text[])'::regprocedure;
  v_definition text := replace(pg_get_functiondef(v_function), E'\r', '');
  v_text text := (select replace(prosrc, E'\r', '') from pg_proc where oid = v_function);
  v_lines text[] := string_to_array(v_text, E'\n'); v_begin integer := array_position(v_lines, 'begin');
  v_head text; v_section text[]; v_line text; v_key text; v_name text; v_calls text := ''; v_count integer := 0; i integer; v_open boolean := false;
begin
  if v_text ~ '\mreturn next\M' then raise exception 'FS-102: the exception scan keeps state between checks'; end if;
  v_head := array_to_string(v_lines[1:v_begin], E'\n');
  for i in v_begin + 1 .. cardinality(v_lines) loop
    v_line := v_lines[i];
    if v_line ~ '^  if ' then
      if v_open then raise exception 'FS-102: unexpected nested check: %', left(v_line, 80); end if;
      v_open := true; v_section := array[v_line];
    elsif v_open then
      v_section := v_section || v_line;
      if v_line ~ '^  end if;' then
        v_open := false;
        v_key := substring(array_to_string(v_section, E'\n') from '''([a-z_]+)''');
        v_name := 'olo_scan_' || v_key; v_count := v_count + 1;
        if to_regprocedure(format('private.%I(uuid,text[])', v_name)) is not null then v_name := v_name || '_' || v_count; end if;
        execute regexp_replace(replace(v_definition, v_text, v_head || E'\n' || array_to_string(v_section, E'\n') || E'\nend;\n'),
          '^CREATE OR REPLACE FUNCTION \S+?\(', format('CREATE FUNCTION private.%I(', v_name));
        execute format('revoke all on function private.%I(uuid,text[]) from public, anon, authenticated, service_role', v_name);
        v_calls := v_calls || format(E'  return query select * from private.%I(p_company, p_codes);\n', v_name);
      end if;
    elsif v_line !~ '^\s*(--.*)?$' and v_line !~ '^end;?\s*$' then
      raise exception 'FS-102: a statement sits outside the checks: %', left(v_line, 80);
    end if;
  end loop;
  if v_open or v_count < 20 then raise exception 'FS-102: review the exception scan (% checks)', v_count; end if;
  execute replace(v_definition, v_text, E'\n-- FS-102: one private function per check.\nbegin\n' || v_calls || E'end;\n');
end
$scan$;

commit;
