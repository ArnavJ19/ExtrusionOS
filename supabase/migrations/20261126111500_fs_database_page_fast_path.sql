begin;

-- Keep search and related-column sorting on the existing query. Ordinary lists
-- order and count the visible rows before hydrating the ten selected records.
do $migration$
declare
  target regprocedure := 'public.get_operation_database_page(text,text,jsonb,text,text,integer,date,date)'::regprocedure;
  definition text := pg_get_functiondef(target);
  anchor constant text := '  v_sql := format($query$';
  fast_path constant text := $path$
  if p_search = '' and v_sort_expression = format('t.%I',v_sort) then
    v_sql := format($query$
      with limited as materialized (
        select t.* from public.%I t where %s
        order by %s %s nulls last, t.id asc limit 10 offset %s
      )
      select jsonb_build_object(
        'rows', coalesce((
          select jsonb_agg(jsonb_strip_nulls(to_jsonb(t) || %s) order by %s %s nulls last,t.id asc)
          from limited t %s
        ),'[]'::jsonb),
        'count',(select count(*) from public.%I t where %s)
      )
    $query$,v_relation,v_where,v_sort_expression,p_direction,(p_page-1)*10,
      v_projection,v_sort_expression,p_direction,v_joins,v_relation,v_where);
    execute v_sql into v_result using v_company,p_search,v_meta,p_date_from,p_date_to;
    return v_result;
  end if;
$path$;
begin
  if (select prosecdef from pg_proc where oid = target)
    or strpos(definition, 'with matched as not materialized (') = 0
    or (length(definition) - length(replace(definition, anchor, ''))) / length(anchor) <> 1 then
    raise exception 'Operation database page changed before installing bounded row hydration';
  end if;
  execute replace(definition, anchor, fast_path || anchor);
end;
$migration$;

commit;
