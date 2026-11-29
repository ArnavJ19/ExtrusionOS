do $contracts$
declare violations text; state_check record; allowed text[]; registered text[];
begin
  select string_agg(rpc, ', ' order by rpc) into violations from (
    select p.proname rpc from pg_proc p
    where p.pronamespace = 'public'::regnamespace and p.prokind = 'f'
      and (has_function_privilege('authenticated',p.oid,'EXECUTE') or has_function_privilege('anon',p.oid,'EXECUTE'))
      and not exists(select 1 from pg_depend d where d.classid='pg_proc'::regclass and d.objid=p.oid and d.deptype='e')
    group by p.proname having count(*) > 1 or p.proname like '%\_legacy' escape '\'
  ) overloaded;
  if violations is not null then raise exception 'Callable RPC overload or legacy entry point: %', violations; end if;

  select string_agg(p.oid::regprocedure::text, ', ' order by p.oid::regprocedure::text) into violations
  from pg_proc p
  where p.pronamespace in ('public'::regnamespace,'private'::regnamespace)
    and p.prokind in ('f','p') and p.prosrc ~* '(\mcurrent_date\M|now\s*\(\s*\)\s*::\s*date\M)';
  if violations is not null then raise exception 'Business-date routines use a server-local date: %',violations; end if;

  select string_agg(relname || '.' || attname, ', ') into violations
  from pg_attrdef d join pg_class c on c.oid=d.adrelid join pg_attribute a on a.attrelid=c.oid and a.attnum=d.adnum
  where c.relnamespace='public'::regnamespace and a.atttypid='date'::regtype
    and pg_get_expr(d.adbin,d.adrelid) ~* '(\mcurrent_date\M|now\s*\(\s*\)\s*::\s*date\M)';
  if violations is not null then raise exception 'Business-date defaults use a server-local date: %',violations; end if;

  if exists(select 1 from private.fs_reference_targets t left join pg_constraint c
      on c.conrelid=format('public.%I',t.child_table)::regclass and c.conname=t.constraint_name
      where c.oid is null or c.contype <> 'f' or c.confdeltype <> 'r' or cardinality(c.conkey) <> 2) then
    raise exception 'Missing history-preserving master reference';
  end if;

  for state_check in select * from (values
    ('dispatch','dispatches','dispatches_delivery_status_check'),
    ('invoice','invoices','invoice_status_check'),
    ('order','orders','orders_current_stage_check'),
    ('production','production_jobs','production_jobs_status_check'),
    ('quote','quotes','quotes_status_check')
  ) t(workflow,relation,constraint_name)
  loop
    select array_agg(matches[1] order by matches[1]) into allowed
    from pg_constraint c cross join lateral regexp_matches(pg_get_constraintdef(c.oid),'''([a-z_]+)''','g') m(matches)
    where c.conrelid = format('public.%I',state_check.relation)::regclass and c.conname = state_check.constraint_name;
    select array_agg(state order by state) into registered from private.fs_workflow_states where workflow = state_check.workflow;
    if allowed is null or allowed is distinct from registered then
      raise exception 'Workflow registry differs from %',state_check.constraint_name;
    end if;
  end loop;
end
$contracts$;
