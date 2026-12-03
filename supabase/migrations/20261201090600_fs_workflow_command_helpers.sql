-- FS-102. Extract the review-command branches from the installed definitions.
-- Rewriting the installed bodies preserves patches made earlier in the chain.
begin;

do $split$
declare
  family text;
  source_signature regprocedure;
  original_body text;
  original_definition text;
  body_lines text[];
  declaration_end integer;
  first_branch integer;
  final_branch integer;
  branch_start integer;
  branch_end integer;
  branch_line text;
  branch_test text;
  branch_key text;
  helper_name text;
  helper_head text;
  helper_tail text;
  dispatcher text;
  actor_label text;
  branch_count integer;
  i integer;
begin
  foreach family in array array['assurance','lifecycle'] loop
    -- Scheduled cycle counts wrap assurance_context; split the underlying
    -- command body so the wrapper and its independent recount checks remain.
    source_signature := format('private.%I(uuid,uuid,jsonb,boolean)',
      case when family = 'assurance' then 'assurance_context_before_scheduled_counts' else family || '_context' end)::regprocedure;
    select prosrc, pg_get_functiondef(oid) into strict original_body, original_definition from pg_proc where oid = source_signature;
    body_lines := regexp_split_to_array(original_body, E'\r?\n');
    declaration_end := array_position(body_lines, 'begin');
    first_branch := null;
    final_branch := null;
    for i in 1..cardinality(body_lines) loop
      if body_lines[i] ~ '^  if a(=| like | in ).* then$' and first_branch is null then first_branch := i; end if;
      if body_lines[i] = '  else raise exception ''NOV: Choose a supported action.'';' then final_branch := i; end if;
    end loop;
    if declaration_end is null or first_branch is null or final_branch is null
        or body_lines[final_branch + 1] <> '  end if;'
        or body_lines[final_branch + 2] not like '  return jsonb_build_object(''source'',v_source,%' then
      raise exception 'Review %.context before extracting command branches', family;
    end if;
    helper_head := array_to_string(body_lines[1:declaration_end], E'\n') || E'\n  v_role := p_role;\n';
    if family = 'assurance' then helper_head := helper_head || E'  v_name := p_name;\n'; end if;
    helper_tail := array_to_string(body_lines[(final_branch + 2):cardinality(body_lines)], E'\n');
    actor_label := case when family = 'assurance' then 'v_name' else 'null' end;
    dispatcher := E'\ndeclare a text := p_mutation ->> ''action''; v_role text; v_name text;\n'
      || array_to_string(body_lines[declaration_end:(first_branch - 1)], E'\n') || E'\n';
    branch_start := first_branch;
    branch_count := 0;
    for i in (first_branch + 1)..final_branch loop
      if i <> final_branch and body_lines[i] !~ '^  elsif a(=| like | in ).* then$' then continue; end if;
      branch_end := i - 1;
      branch_line := body_lines[branch_start];
      branch_test := regexp_replace(branch_line, '^  (els)?if (.+) then$', '\2');
      branch_key := substring(branch_test from '''([a-z][a-z_.]*)');
      if branch_key is null or branch_test = branch_line then
        raise exception 'Unexpected command boundary in %: %', family, branch_line;
      end if;
      helper_name := family || '_prepare_' || trim(trailing '_' from replace(branch_key,'.','_'));
      execute format('create function private.%I(p_company uuid, p_actor uuid, p_mutation jsonb, p_lock boolean, p_role text, p_name text)
        returns jsonb language plpgsql set search_path = public, private as %L',
        helper_name, helper_head || array_to_string(body_lines[(branch_start + 1):branch_end], E'\n') || E'\n' || helper_tail);
      execute format('revoke all on function private.%I(uuid,uuid,jsonb,boolean,text,text) from public, anon, authenticated, service_role', helper_name);
      dispatcher := dispatcher || branch_line || format(E'\n    return private.%I(p_company,p_actor,p_mutation,p_lock,v_role,%s);\n', helper_name, actor_label);
      branch_start := i;
      branch_count := branch_count + 1;
    end loop;
    if branch_count <> (case when family = 'assurance' then 23 else 16 end) then
      raise exception 'Review % command branches: found %', family, branch_count;
    end if;
    dispatcher := dispatcher || body_lines[final_branch] || E'\n  end if;\nend;\n';
    execute replace(original_definition, original_body, dispatcher);
  end loop;
end
$split$;

do $purchase$
declare
  signature regprocedure := 'private.ap7_purchase_lifecycle_v1(text,jsonb)'::regprocedure;
  definition text;
  source text;
  lines text[];
  preamble text;
  routine_name text;
  command text;
  dispatcher text := E'\nbegin\n  if jsonb_typeof(p_payload) is distinct from ''object'' or p_payload ? ''company_id'' then\n'
    || E'    raise exception ''Invalid purchase lifecycle request'';\n  end if;\n  case p_command\n';
  first_branch integer;
  final_branch integer;
  branch_start integer;
  branches integer := 0;
  i integer;
begin
  select prosrc, pg_get_functiondef(oid) into strict source, definition from pg_proc where oid = signature;
  lines := regexp_split_to_array(source,E'\r?\n');
  first_branch := array_position(lines, '  if p_command=''dashboard.load'' then');
  final_branch := array_position(lines, '  raise exception ''Unknown purchase lifecycle command'';');
  if first_branch is null or final_branch is null or lines[final_branch-1] <> '  end if;' then
    raise exception 'Review the installed purchase lifecycle before extracting command branches';
  end if;
  preamble := array_to_string(lines[1:first_branch-1],E'\n') || E'\n';
  branch_start := first_branch;
  for i in (first_branch + 1)..(final_branch - 1) loop
    if i <> final_branch - 1 and lines[i] !~ '^  elsif p_command=''[a-z.]+'' then$' then continue; end if;
    command := substring(lines[branch_start] from 'p_command=''([a-z.]+)''');
    if command is null then raise exception 'Unexpected purchase command boundary'; end if;
    routine_name := 'fs_purchase_prepare_' || replace(command,'.','_');
    execute format('create function private.%I(p_command text, p_payload jsonb) returns jsonb
      language plpgsql set search_path = public,private as %L',
      routine_name, preamble || array_to_string(lines[branch_start+1:i-1],E'\n') || E'\nend;\n');
    execute format('revoke all on function private.%I(text,jsonb) from public,anon,authenticated,service_role',routine_name);
    dispatcher := dispatcher || format(E'    when %L then return private.%I(p_command,p_payload);\n',command,routine_name);
    branch_start := i;
    branches := branches + 1;
  end loop;
  if branches <> 14 then raise exception 'Review the installed purchase lifecycle command count: %',branches; end if;
  dispatcher := dispatcher || E'    else raise exception ''Unknown purchase lifecycle command'';\n  end case;\nend;\n';
  execute replace(definition,source,dispatcher);
end
$purchase$;

commit;
